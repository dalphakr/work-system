import { Button } from "@work-system/ui/components/ui/button";
import { ButtonGroup } from "@work-system/ui/components/ui/button-group";
import { Checkbox } from "@work-system/ui/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@work-system/ui/components/ui/dropdown-menu";
import { cn } from "@work-system/ui/lib/utils";
import {
  ThreadAvatar,
  type ThreadSize,
  threadPaddingX,
} from "@work-system/ui/patterns/thread/thread-parts";
import {
  ChevronDown,
  Lock,
  Pause,
  PenLine,
  Play,
  Square,
  Trash2,
  UserRound,
  UsersRound,
} from "lucide-react";
import { Fragment, useId, useLayoutEffect, useRef, useState } from "react";
import { offset, tailStart, unidentified, type Voice } from "./format";
import { SpeechViewport, TranscriptToggle } from "./speech-viewport";
import "./live.css";

type Turn = {
  id: string;
  speaker: Voice;
  startMs: number;
  text: string;
  interim?: boolean;
  uncertain?: boolean;
};
type Live = {
  elapsedMs: number;
  turns: Turn[];
  systemAudio?: boolean;
  isPrivate: boolean;
  incomplete?: boolean;
  level?: number;
  cannotResume?: boolean;
};

export function CapturePrivacy({
  value,
  onChange,
  locked,
  iconOnly,
}: {
  value: boolean;
  onChange: (value: boolean) => void;
  locked?: boolean;
  iconOnly?: boolean;
}) {
  const privacyId = useId();
  return (
    <label
      htmlFor={privacyId}
      className="inline-flex h-8 shrink-0 items-center gap-1"
    >
      <Checkbox
        id={privacyId}
        checked={value}
        disabled={locked}
        onCheckedChange={onChange}
        aria-label="Private"
      />
      {iconOnly ? (
        <Lock aria-hidden className="size-4" />
      ) : (
        <span>Private</span>
      )}
    </label>
  );
}

export function LiveTimer({
  ms,
  paused = false,
}: {
  ms: number;
  paused?: boolean;
}) {
  return (
    <span className="inline-flex h-7 shrink-0 items-center gap-2 whitespace-nowrap font-medium tabular-nums">
      <span
        aria-hidden
        className={cn(
          "size-2 rounded-full",
          paused
            ? "border-2 border-muted-foreground"
            : "bg-destructive motion-safe:animate-pulse",
        )}
      />
      {offset(ms)}
      {paused && (
        <span className="font-normal text-muted-foreground">Paused</span>
      )}
    </span>
  );
}

export function CapturePill({
  state,
  onShow,
  paused,
  destination,
  instruction,
}: {
  state: Live;
  onShow: () => void;
  paused: boolean;
  destination?: string;
  instruction?: string;
}) {
  const turn = state.turns.at(-1);
  const title = destination
    ? `Return to # ${destination}`
    : "Show live transcript";
  return (
    <button
      type="button"
      className="inline-flex h-7 min-w-0 max-w-130 items-center gap-2 rounded-full border bg-background pr-2.5 pl-2 text-sm shadow-xs hover:bg-muted"
      aria-label={instruction ? `${instruction} ${title}` : title}
      title={title}
      onClick={onShow}
    >
      {instruction ? (
        <span className="truncate">{instruction}</span>
      ) : (
        <LiveTimer ms={state.elapsedMs} paused={paused} />
      )}
      {state.isPrivate && <Lock className="size-3.5 shrink-0" />}
      {destination ? (
        <span className="truncate"># {destination}</span>
      ) : (
        turn && (
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="max-w-32 truncate font-medium @max-[440px]/composer:hidden">
              {turn.speaker.name}
            </span>
            <span className="flex min-w-0 justify-end overflow-hidden whitespace-nowrap text-muted-foreground">
              <span className="shrink-0">{turn.text}</span>
            </span>
          </span>
        )
      )}
    </button>
  );
}

function LevelMeter({ level, paused }: { level?: number; paused: boolean }) {
  const value = paused || !level ? 0 : Math.max(0, Math.min(level, 1));
  return (
    <span className="inline-flex size-4 shrink-0 items-center justify-center gap-0.5 text-foreground">
      <meter
        className="sr-only"
        aria-label="Input level"
        min={0}
        max={100}
        value={Math.round(value * 100)}
      />
      {[5, 12, 7, 9].map((peak) => (
        <span
          key={peak}
          className="w-0.5 rounded-full bg-current motion-safe:transition-all motion-safe:duration-100"
          style={{ height: 2 + Math.round(value * peak) }}
        />
      ))}
    </span>
  );
}

function CaptionWords({
  turn,
  latest,
  paused,
  start = 0,
}: {
  turn: Turn;
  latest: boolean;
  paused: boolean;
  start?: number;
}) {
  const text = turn.text.slice(start);
  const provisional = latest && turn.interim;
  const split = provisional
    ? (Array.from(text.matchAll(/\S+/gu)).at(-3)?.index ?? 0)
    : text.length;
  return (
    <span className="text-foreground">
      {start > 0 && <span className="text-muted-foreground">… </span>}
      {text.slice(0, split)}
      {provisional && (
        <span className={cn("text-muted-foreground", !paused && "ws-interim")}>
          {text.slice(split)}
        </span>
      )}
    </span>
  );
}

function ExchangeMeasure({
  previous,
  current,
  paused,
}: {
  previous?: Turn;
  current?: Turn;
  paused: boolean;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const [ranges, setRanges] = useState({ previous: 0, current: 0 });
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || !current) return;
    const [last, before] = Array.from(
      element.querySelectorAll<HTMLElement>("[data-words]"),
    ).reverse();
    if (!last) return;
    let measuredWidth = "";
    let measuredLimit = 0;
    const measure = () => {
      const style = getComputedStyle(last);
      const limit = Number.parseFloat(style.maxHeight);
      const line = Number.parseFloat(style.lineHeight);
      // Fitting changes the height. Only a new width or CSS line budget needs a refit.
      if (!last.clientWidth || !limit || !line) return;
      if (style.width === measuredWidth && limit === measuredLimit) return;
      measuredWidth = style.width;
      measuredLimit = limit;
      function fit(node: HTMLElement, turn: Turn, budget: number) {
        // The probe grows upward, outside the layout and scroll extent of the caption.
        const probe = document.createElement("span");
        probe.setAttribute("aria-hidden", "true");
        const interim = node === last && turn.interim && !paused;
        if (interim) probe.className = "ws-interim";
        node.append(probe);
        const paint = (at: number) => {
          probe.textContent = `${at ? "… " : ""}${turn.text.slice(at)}`;
        };
        const at = tailStart(turn.text, 0, (pos, reserve) => {
          paint(pos);
          const extra = reserve && interim && budget >= 2 * line ? line : 0;
          return probe.offsetHeight <= budget - extra + 1;
        });
        paint(at);
        const height = probe.offsetHeight;
        probe.remove();
        return { at, height };
      }
      const { at: start, height } = fit(last, current, limit);
      let prior = 0;
      if (before && previous) {
        // CSS already reserves one line for the prior turn, plus any unused lines.
        const remaining = line + Math.max(0, limit - height);
        prior = fit(before, previous, remaining).at;
      }
      setRanges((old) =>
        old.current === start && old.previous === prior
          ? old
          : { current: start, previous: prior },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(last);
    return () => observer.disconnect();
  }, [current, previous, paused]);
  return (
    <span className="ws-live-exchange" ref={box}>
      {!current && (
        <span className="col-span-full text-muted-foreground">
          {paused ? "Nothing transcribed yet" : "Listening…"}
        </span>
      )}
      {[previous, current].map(
        (turn) =>
          turn && (
            <span key={turn.id} className="ws-live-turn">
              <span title={turn.speaker.name} className="truncate font-medium">
                {turn.speaker.name}
              </span>
              <span data-words="" title={turn.text}>
                <CaptionWords
                  turn={turn}
                  latest={turn === current}
                  paused={paused}
                  start={turn === current ? ranges.current : ranges.previous}
                />
              </span>
            </span>
          ),
      )}
    </span>
  );
}

function Expanded({
  state,
  paused,
  avatar,
}: {
  state: Live;
  paused: boolean;
  avatar: (id: string) => string | undefined;
}) {
  return (
    <SpeechViewport>
      <div className="flex max-w-250 flex-col gap-4 px-6 pt-4 pb-5">
        {state.turns.map((turn, i) => (
          <Fragment key={turn.id}>
            <div className="flex min-w-0 gap-2">
              {turn.speaker.memberId ? (
                <ThreadAvatar
                  size="floating"
                  person={{
                    name: turn.speaker.name,
                    avatarSrc: avatar(turn.speaker.memberId),
                  }}
                />
              ) : (
                <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs text-muted-foreground">
                  {unidentified(turn.speaker) ||
                  turn.speaker.id === "unknown" ? (
                    <UserRound className="size-3" />
                  ) : (
                    turn.speaker.name.slice(0, 1)
                  )}
                </span>
              )}
              <div className="min-w-0 wrap-anywhere">
                <div className="flex min-h-6 flex-wrap items-center gap-2">
                  <span className="font-medium">{turn.speaker.name}</span>
                  <span className="text-muted-foreground">
                    {offset(turn.startMs)}
                  </span>
                </div>
                <CaptionWords
                  turn={turn}
                  latest={i === state.turns.length - 1}
                  paused={paused}
                />
              </div>
            </div>
            {turn.uncertain && (
              <div className="flex min-h-6 items-center gap-2 text-muted-foreground">
                <span className="inline-flex w-6 shrink-0 justify-center">
                  <UsersRound aria-hidden className="size-4" />
                </span>
                <span>
                  Unclear speech ·{" "}
                  <span className="tabular-nums">{offset(turn.startMs)}</span> ·
                  Some words may be missing
                </span>
              </div>
            )}
          </Fragment>
        ))}
        {!state.turns.length && !paused && (
          <p className="text-muted-foreground">Listening…</p>
        )}
        {state.incomplete && (
          <p className="text-muted-foreground">
            Part of the conversation may be missing.
          </p>
        )}
        {paused && (
          <div className="flex items-center gap-3 text-xs font-medium text-muted-foreground">
            <span aria-hidden className="h-px flex-1 bg-border" />
            Paused at {offset(state.elapsedMs)}
            <span aria-hidden className="h-px flex-1 bg-border" />
          </div>
        )}
      </div>
    </SpeechViewport>
  );
}

export function LiveCapture(props: {
  state: Live;
  paused: boolean;
  expanded: boolean;
  tablet: boolean;
  size: ThreadSize;
  scope: string;
  source: string;
  draft: boolean;
  busy: boolean;
  error?: string;
  avatar: (id: string) => string | undefined;
  onWrite: () => void;
  onToggle: () => void;
  onPause: () => void;
  onStop: () => void;
  onDiscard: () => void;
  privacyLocked?: boolean;
  onPrivate: (value: boolean) => void;
}) {
  const { state, expanded, paused, size, tablet, busy } = props;
  const small = size === "floating";
  const icon = tablet ? "icon-lg" : "icon-sm";
  const toggle = useRef<HTMLButtonElement>(null);
  const wasExpanded = useRef(expanded);
  useLayoutEffect(() => {
    if (wasExpanded.current !== expanded)
      toggle.current?.focus({ preventScroll: true });
    wasExpanded.current = expanded;
  }, [expanded]);
  const fold = (
    <TranscriptToggle
      ref={toggle}
      expanded={expanded}
      onToggle={props.onToggle}
    />
  );
  return (
    <div
      data-transcription={expanded ? "expanded" : "live"}
      data-tablet={tablet || undefined}
      className={cn(
        "@container relative flex min-h-0 flex-col bg-background text-sm",
        expanded ? "flex-1" : "border-t shadow-sm shadow-primary/5",
      )}
    >
      {expanded ? (
        <>
          <div className="ws-live-head flex items-center gap-3 border-b px-6 py-3">
            <span className="truncate font-medium">Live transcript</span>
            {fold}
          </div>
          <Expanded {...props} />
        </>
      ) : (
        <div className={cn("ws-live-preview", threadPaddingX[size])}>
          {fold}
          <SpeechViewport
            preview={{
              expand: props.onToggle,
              measure: state.turns.length <= 2 && (
                <ExchangeMeasure
                  current={state.turns.at(-1)}
                  previous={state.turns.at(-2)}
                  paused={paused}
                />
              ),
            }}
          >
            <div className="ws-live-exchange ws-live-history">
              {!state.turns.length && (
                <span className="col-span-full text-muted-foreground">
                  {paused ? "Nothing transcribed yet" : "Listening…"}
                </span>
              )}
              {state.turns.map((turn, index) => (
                <div key={turn.id} className="ws-live-turn">
                  <span
                    title={turn.speaker.name}
                    className="truncate font-medium"
                  >
                    {turn.speaker.name}
                  </span>
                  <span data-words="">
                    <CaptionWords
                      turn={turn}
                      latest={index === state.turns.length - 1}
                      paused={paused}
                    />
                  </span>
                </div>
              ))}
            </div>
          </SpeechViewport>
        </div>
      )}
      {props.error && (
        <p
          role="alert"
          className={cn(threadPaddingX[size], "pb-2 text-destructive")}
        >
          {props.error}
        </p>
      )}
      <div
        className={cn(
          "flex shrink-0 flex-wrap items-end justify-between gap-2 pb-4",
          state.systemAudio && "items-center",
          threadPaddingX[size],
          expanded && "border-t pt-3",
        )}
      >
        <div
          className={cn(
            "flex min-w-0 items-center gap-2",
            state.systemAudio &&
              "@max-[637px]:basis-full @max-[368px]:flex-wrap @max-[368px]:gap-y-1",
          )}
        >
          <LiveTimer paused={paused} ms={state.elapsedMs} />
          {state.systemAudio ? (
            <span className="text-muted-foreground whitespace-nowrap">
              {props.source}
            </span>
          ) : (
            expanded &&
            size === "standard" && (
              <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground @max-[760px]:hidden">
                <LevelMeter level={state.level} paused={paused} />
                <span className="truncate">{props.source}</span>
              </span>
            )
          )}
        </div>
        <div className="ml-auto flex items-center gap-2 @max-[440px]:gap-1">
          <span
            className={cn(
              "inline-flex items-center",
              small ? "gap-0.5" : expanded ? "gap-2" : "gap-1",
            )}
          >
            <Button
              variant="ghost"
              size={icon}
              className="relative"
              aria-label="Write a message"
              title="Write a message"
              onClick={props.onWrite}
            >
              <PenLine />
              {props.draft && (
                <span className="absolute top-1 right-1 size-1.5 rounded-full bg-foreground ring-2 ring-background" />
              )}
            </Button>
            <Button
              variant={paused ? "outline" : "ghost"}
              size={paused && !small ? "sm" : icon}
              disabled={busy || (paused && state.cannotResume)}
              aria-label={paused ? "Resume" : "Pause"}
              title={paused ? "Resume" : "Pause"}
              onClick={props.onPause}
            >
              {paused ? (
                <>
                  <Play />
                  {!small && (
                    <span
                      className={cn(
                        "@max-[580px]:hidden",
                        state.systemAudio && "@min-[637px]:@max-[704px]:hidden",
                      )}
                    >
                      Resume
                    </span>
                  )}
                </>
              ) : (
                <Pause />
              )}
            </Button>
          </span>
          {!expanded && !small && (
            <span className="mx-1 h-4 w-px bg-input @max-[580px]:hidden" />
          )}
          <CapturePrivacy
            locked={busy || props.privacyLocked}
            value={state.isPrivate}
            onChange={props.onPrivate}
            iconOnly={expanded && small}
          />
          <ButtonGroup>
            <Button
              variant="outline"
              size={tablet ? "lg" : "default"}
              onClick={props.onStop}
              disabled={busy}
              className="gap-2"
            >
              <span
                aria-hidden
                className="inline-grid size-3 place-items-center"
              >
                <span className="size-2.5 rounded-xs bg-destructive" />
              </span>
              Stop
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="outline"
                    size={tablet ? "icon-lg" : "icon"}
                    disabled={busy}
                    aria-label="More options"
                  />
                }
              >
                <ChevronDown />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                side="top"
                className="w-66 max-w-(--available-width)"
              >
                <DropdownMenuItem
                  className="items-start"
                  onClick={props.onStop}
                >
                  <Square className="mt-0.5 fill-current" />
                  <span>
                    Stop and post thread
                    <span className="block text-xs text-muted-foreground">
                      {props.scope}
                    </span>
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  className="items-start"
                  onClick={props.onDiscard}
                >
                  <Trash2 className="mt-0.5" />
                  <span>
                    Discard transcript
                    <span className="block text-xs text-muted-foreground">
                      Nothing is posted
                    </span>
                  </span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </ButtonGroup>
        </div>
      </div>
    </div>
  );
}
