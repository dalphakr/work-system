import {
  ArrowLeftIcon,
  CaptionsIcon,
  FileAudioIcon,
  GaugeIcon,
  LoaderCircleIcon,
  MaximizeIcon,
  MinimizeIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  RotateCwIcon,
  WifiOffIcon,
  XIcon,
} from "lucide-react";
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { fileSize } from "../transfer";
import { Empty, Row } from "../ui";
import { useApp } from "../workspace";
import { ReaderState } from "./browser";
import { NoPreview } from "./file-states";
import { useReaderSurface } from "./reader-surface";
import { splitTimeline, videoLayout } from "./video-layout";
import { waveDuration } from "./wave-duration";
import "./player.css";

type MediaProps = {
  name: string;
  url: string;
  size: number;
  track?: string;
  retry: () => void;
};

export function VideoFailure({
  name,
  retry,
}: Pick<MediaProps, "name" | "retry">) {
  return (
    <div className="fr-media-failure">
      <ReaderState
        alert
        icon={WifiOffIcon}
        title="Couldn't play this video"
        text={`The download of ${name} stopped before it finished. Check the connection, then try again.`}
        retry={retry}
      />
    </div>
  );
}

export function Picture({
  url,
  name,
  size,
  retry,
  save,
  pending,
}: MediaProps & { save: () => void; pending: boolean }) {
  const [zoom, set] = useState(false);
  const [broken, fail] = useState(false);
  useReaderSurface(broken ? undefined : "media");
  const box = useRef<HTMLButtonElement>(null);
  const tap = useRef<{ at: number; x: number; y: number } | undefined>(
    undefined,
  );
  useLayoutEffect(() => {
    const port = box.current;
    if (!port) return;
    port.scrollLeft = zoom ? (port.scrollWidth - port.clientWidth) / 2 : 0;
    port.scrollTop = zoom ? (port.scrollHeight - port.clientHeight) / 2 : 0;
  }, [zoom]);
  if (broken)
    return (
      <NoPreview
        name={name}
        size={size}
        save={save}
        pending={pending}
        retry={() => {
          fail(false);
          set(false);
          retry();
        }}
      />
    );
  return (
    <>
      <button
        type="button"
        className="fr-picture"
        data-zoom={zoom || undefined}
        ref={box}
        aria-label={zoom ? "Zoom out" : "Zoom in"}
        onClick={(e) => {
          const previous = tap.current;
          // Some touch WebViews report both taps with a click count of one.
          if (
            e.detail === 0 ||
            e.detail === 2 ||
            (previous &&
              e.timeStamp - previous.at < 350 &&
              Math.hypot(previous.x - e.clientX, previous.y - e.clientY) < 24)
          ) {
            tap.current = undefined;
            set(!zoom);
          } else tap.current = { at: e.timeStamp, x: e.clientX, y: e.clientY };
        }}
      >
        <img src={url} alt={name} onError={() => fail(true)} />
      </button>
      {zoom && (
        <button
          className="fr-reset"
          type="button"
          aria-label="Reset zoom"
          onClick={() => {
            set(false);
            box.current?.focus();
          }}
        >
          200%
          <XIcon size={14} strokeWidth={2.4} aria-hidden />
        </button>
      )}
    </>
  );
}

function Unavailable() {
  return (
    <Empty>
      Can’t preview this format on this device. Use the file menu to save a
      copy.
    </Empty>
  );
}

function clock(value: number) {
  const whole = Math.max(0, Math.floor(value));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = String(whole % 60).padStart(2, "0");
  return [
    hours || undefined,
    hours ? String(minutes).padStart(2, "0") : minutes,
    seconds,
  ]
    .filter((part) => part !== undefined)
    .join(":");
}

function useMetadata(name: string, size: number, audio?: Uint8Array) {
  const [duration, set] = useState(() => (audio && waveDuration(audio)) ?? 0);
  const [problem, fail] = useState<number>();
  const measure = useCallback((media: HTMLMediaElement | null) => {
    if (media && Number.isFinite(media.duration) && media.duration > 0)
      set(media.duration);
  }, []);
  const props = {
    onDurationChange: (event: { currentTarget: HTMLMediaElement }) =>
      measure(event.currentTarget),
    onLoadedMetadata: (event: { currentTarget: HTMLMediaElement }) =>
      measure(event.currentTarget),
    onError: (event: { currentTarget: HTMLMediaElement }) =>
      fail(event.currentTarget.error?.code ?? 4),
  };
  const meta = [
    name.split(".").pop()?.toUpperCase(),
    fileSize(size),
    duration ? clock(duration) : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  return { meta, duration, measure, props, problem, fail };
}

export function AudioPlayer({
  url,
  name,
  track,
  size,
  bytes,
}: MediaProps & { bytes: Uint8Array }) {
  const ui = useApp();
  const { meta, duration, measure, props, problem } = useMetadata(
    name,
    size,
    bytes,
  );
  const seek = useRef<number | null>(null);
  const player = useRef<HTMLAudioElement>(null);
  const [time, update] = useState(0);
  const [playing, play] = useState(false);
  const [waiting, wait] = useState(false);
  useLayoutEffect(() => {
    const media = player.current;
    if (!media) return;
    measure(media);
    return () => media.pause();
  }, [measure]);
  if (problem) return <Unavailable />;
  const at = duration ? Math.min(time, duration) : time;
  const left = clock(Math.floor(duration) - Math.floor(at));
  const busy = playing && waiting;
  const Icon = busy ? LoaderCircleIcon : playing ? PauseIcon : PlayIcon;
  function toggle() {
    const media = player.current;
    if (!media) return;
    if (!media.paused) return media.pause();
    void media.play().catch((error) => {
      if (player.current !== media || error.name === "AbortError") return;
      play(false);
      wait(false);
      ui.toast("Couldn't play this audio");
    });
  }
  return (
    <div className="fr-audio">
      <div className="fr-audio-tile">
        <FileAudioIcon size={36} strokeWidth={1.6} aria-hidden />
      </div>
      <b>{name}</b>
      <small>{meta}</small>
      <audio
        ref={player}
        src={url}
        aria-label={name}
        preload="metadata"
        {...props}
        onLoadedMetadata={(event) => {
          const media = event.currentTarget;
          measure(media);
          if (seek.current !== null && Number.isFinite(media.duration)) {
            media.currentTime = Math.min(media.duration, seek.current);
            seek.current = null;
            update(media.currentTime);
          }
        }}
        onPlay={(e) => {
          play(true);
          wait(e.currentTarget.readyState < 3);
        }}
        onPlaying={() => {
          play(true);
          wait(false);
        }}
        onPause={() => {
          play(false);
          wait(false);
        }}
        onWaiting={() => wait(true)}
        onTimeUpdate={(e) => update(e.currentTarget.currentTime)}
        onEnded={() => {
          play(false);
          wait(false);
          update(0);
        }}
      >
        {track && <track kind="captions" label="Captions" src={track} />}
      </audio>
      <div className="fr-audio-controls">
        <button
          type="button"
          aria-label={`${playing ? "Pause" : "Play"} ${name}${busy ? ", loading" : ""}`}
          aria-busy={busy}
          onClick={toggle}
        >
          <Icon size={22} className={busy ? "spin" : undefined} aria-hidden />
        </button>
        <div className="fr-audio-seek">
          <input
            type="range"
            aria-label="Playback position"
            min={0}
            max={duration || 1}
            step={0.1}
            disabled={!duration}
            aria-valuetext={
              duration
                ? `${clock(at)} of ${clock(duration)}`
                : `${clock(at)}, length not available yet`
            }
            style={
              {
                "--progress": duration ? `${(at / duration) * 100}%` : "0%",
              } as CSSProperties
            }
            value={duration ? at : 0}
            onChange={(e) => {
              if (!player.current || !duration) return;
              const value = e.currentTarget.valueAsNumber;
              if (!player.current.readyState) {
                // Preserve a scrub made before WebKit starts the decoder.
                seek.current = value;
                update(value);
              } else {
                player.current.currentTime = value;
                update(player.current.currentTime);
              }
            }}
          />
          <div>
            <small>{clock(at)}</small>
            <small
              role="timer"
              aria-label={
                duration ? `${left} remaining` : "Length not available yet"
              }
            >
              {duration ? `−${left}` : "–:––"}
            </small>
          </div>
        </div>
      </div>
    </div>
  );
}

function cueText(cue: TextTrackCue) {
  return cue instanceof VTTCue ? (cue.getCueAsHTML().textContent ?? "") : "";
}

// Measure the chosen track using the reader's actual font and line breaks.
// Don't add every cue to the page or force layout on each playback tick.
function measureTrack(
  frame: HTMLElement,
  track: TextTrack,
  receive: (height: number) => void,
) {
  const cues = track.cues;
  if (!cues?.length) return;
  const probe = document.createElement("div");
  probe.className = "fr-vcap fr-cue-probe";
  probe.ariaHidden = "true";
  probe.inert = true;
  frame.append(probe);
  let index = 0;
  let largest = 0;
  let request = 0;
  function group() {
    if (!cues || !probe.isConnected) return;
    const limit = Math.min(index + 64, cues.length);
    const fragment = document.createDocumentFragment();
    for (; index < limit; index++) {
      const cue = cues[index];
      if (!cue) continue;
      const item = document.createElement("span");
      item.textContent = cueText(cue);
      fragment.append(item);
    }
    probe.replaceChildren(fragment);
    const style = getComputedStyle(probe);
    const padding =
      parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    let max = largest;
    for (const child of probe.children)
      max = Math.max(
        max,
        Math.ceil(child.getBoundingClientRect().height + padding),
      );
    if (max > largest) {
      largest = max;
      receive(max);
    }
    if (index < cues.length) request = requestAnimationFrame(group);
    else probe.remove();
  }
  group();
  return () => {
    cancelAnimationFrame(request);
    probe.remove();
  };
}

function observeVideoLayout(
  box: HTMLElement,
  ios: boolean,
  full: boolean,
  track?: TextTrack,
) {
  const bar = box.querySelector<HTMLElement>(".fr-vbar");
  const cue = box.querySelector<HTMLElement>(".fr-vcap");
  const times = Array.from(box.querySelectorAll("small"));
  const buttons = bar?.querySelectorAll("button").length ?? 0;
  let cancel: (() => void) | undefined;
  let measured = "";
  let reserve = 0;
  function position() {
    const labels = times.reduce((sum, label) => sum + label.offsetWidth, 0);
    const stacked =
      !!bar && splitTimeline(bar.clientWidth, labels, buttons, full);
    bar?.toggleAttribute("data-stacked", stacked);
    const bottom = ios ? 42 : (bar?.offsetHeight ?? 0) + (full ? 8 : 0);
    const height = Math.max(cue?.offsetHeight ?? 0, reserve);
    const layout = videoLayout({
      height: box.clientHeight,
      top: ios ? 42 : full ? 56 : 0,
      bottom,
      caption: height,
      full,
      allowBand: true,
    });
    box.style.setProperty("--bar-height", `${bottom}px`);
    box.style.setProperty("--center-y", `${layout.center}px`);
    box.style.setProperty("--caption-height", `${height}px`);
    box.toggleAttribute("data-compact", layout.compact);
    box.toggleAttribute("data-band", layout.band);
  }
  function measure() {
    if (!box.isConnected || !box.clientHeight) return;
    if (track && cue && !full) {
      const style = getComputedStyle(cue);
      const key = [
        box.clientWidth,
        style.fontSize,
        style.fontFamily,
        style.lineHeight,
        track.cues?.length,
      ].join("/");
      if (measured !== key) {
        measured = key;
        cancel?.();
        reserve = 0;
        cancel = measureTrack(box, track, (height) => {
          reserve = height;
          position();
        });
      }
    }
    position();
  }
  const observer = new ResizeObserver(measure);
  for (const el of [box, bar, cue, ...times]) {
    if (el) observer.observe(el);
  }
  const fonts = () => {
    measured = "";
    measure();
  };
  document.fonts?.addEventListener("loadingdone", fonts);
  measure();
  return () => {
    document.fonts?.removeEventListener("loadingdone", fonts);
    cancel?.();
    observer.disconnect();
    box.removeAttribute("data-band");
    box.removeAttribute("data-compact");
  };
}

export function VideoPlayer({ url, name, track, size, retry }: MediaProps) {
  const ui = useApp();
  const ios = ui.api.platform === "ios";
  const { meta, duration, measure, props, problem, fail } = useMetadata(
    name,
    size,
  );
  const video = useRef<HTMLVideoElement>(null);
  const captionsTrack = useRef<HTMLTrackElement>(null);
  const frame = useRef<HTMLFieldSetElement>(null);
  const [status, change] = useState<"rest" | "playing" | "paused" | "ended">(
    "rest",
  );
  const [waiting, wait] = useState(false);
  const [time, update] = useState(0);
  const [rate, speed] = useState(1);
  const [show, reveal] = useState(true);
  const [full, expand] = useState(false);
  const [cc, captions] = useState(false);
  const [cue, caption] = useState("");
  const [inlineTrack, setInlineTrack] = useState<TextTrack>();
  const timeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const playing = status === "playing";
  const ended = status === "ended";
  const visible = status !== "rest" && (show || waiting || !playing);
  function controls() {
    reveal(true);
    clearTimeout(timeout.current);
    timeout.current = setTimeout(() => {
      if (
        document.documentElement.dataset.input !== "keyboard" ||
        !frame.current?.contains(document.activeElement)
      )
        reveal(false);
    }, 3000);
  }
  useLayoutEffect(() => {
    measure(video.current);
  }, [measure]);
  useEffect(() => () => clearTimeout(timeout.current), []);
  useEffect(() => {
    if (!full) return;
    function exit(event: Event) {
      event.preventDefault();
      expand(false);
    }
    window.addEventListener("reader-back", exit);
    return () => window.removeEventListener("reader-back", exit);
  }, [full]);
  useLayoutEffect(() => {
    const media = video.current;
    const source = captionsTrack.current;
    const subtitles = source?.track;
    if (!media || !track || !subtitles || (!ios && !cc)) {
      setInlineTrack(undefined);
      caption("");
      return;
    }
    function sync() {
      // UIKit owns language selection, picture in picture and full screen.
      // Only mirror an already selected track while playing inline.
      if (
        !media ||
        !subtitles ||
        (ios &&
          (subtitles.mode !== "showing" ||
            ("webkitPresentationMode" in media &&
              media.webkitPresentationMode !== "inline") ||
            document.fullscreenElement === media))
      ) {
        setInlineTrack(undefined);
        caption("");
        return;
      }
      setInlineTrack(subtitles.cues?.length ? subtitles : undefined);
      caption(Array.from(subtitles.activeCues ?? [], cueText).join("\n"));
    }
    source.addEventListener("load", sync);
    subtitles.addEventListener("cuechange", sync);
    if (ios) {
      media.textTracks.addEventListener("change", sync);
      media.addEventListener("webkitpresentationmodechanged", sync);
      media.addEventListener("fullscreenchange", sync);
    } else subtitles.mode = "hidden";
    sync();
    return () => {
      source.removeEventListener("load", sync);
      subtitles.removeEventListener("cuechange", sync);
      media.textTracks.removeEventListener("change", sync);
      media.removeEventListener("webkitpresentationmodechanged", sync);
      media.removeEventListener("fullscreenchange", sync);
      if (!ios) subtitles.mode = "disabled";
    };
  }, [cc, ios, track, problem]);
  const inline = track && (ios || cc) ? inlineTrack : undefined;
  useLayoutEffect(() => {
    const box = frame.current;
    if (!box || problem || (ios && !inline)) return;
    return observeVideoLayout(box, ios, full, inline);
  }, [ios, full, inline, problem, track]);
  function toggle() {
    const media = video.current;
    if (!media) return;
    controls();
    if (!media.paused) {
      media.pause();
      return;
    }
    if (media.ended) media.currentTime = 0;
    void media.play().catch((error) => {
      if (!media.isConnected || error.name === "AbortError") return;
      if (media.error) fail(media.error.code);
      else ui.toast("Couldn't start playback. Try again.");
    });
  }
  function seek(value: number) {
    if (video.current && duration)
      video.current.currentTime = Math.max(0, Math.min(value, duration));
    if (video.current && ended && video.current.currentTime < duration)
      change("paused");
    controls();
  }
  const Main = waiting
    ? LoaderCircleIcon
    : playing
      ? PauseIcon
      : ended
        ? RotateCcwIcon
        : PlayIcon;
  const Full = full ? MinimizeIcon : MaximizeIcon;
  useReaderSurface(problem ? undefined : full ? "video" : "media");
  const verb = playing ? "Pause" : ended ? "Replay" : "Play";
  if (problem === 2)
    return (
      <VideoFailure
        name={name}
        retry={() => {
          fail(undefined);
          retry();
        }}
      />
    );
  if (problem) return <Unavailable />;
  return (
    <div
      className="fr-video"
      data-full={full || undefined}
      data-show={visible || undefined}
      data-rest={status === "rest" || undefined}
    >
      <fieldset
        className="fr-vframe"
        ref={frame}
        aria-label={`Video player, ${name}`}
      >
        <video
          ref={video}
          controls={ios && status !== "rest"}
          playsInline
          // Request a decoded frame without starting playback on WebKit.
          src={ios ? `${url}#t=0.001` : url}
          preload="metadata"
          aria-label={name}
          {...props}
          onPlay={() => {
            change("playing");
            controls();
          }}
          onPlaying={() => {
            wait(false);
            controls();
          }}
          onPause={() => {
            wait(false);
            change("paused");
          }}
          onWaiting={() => wait(true)}
          onEnded={(e) => {
            wait(false);
            update(e.currentTarget.currentTime);
            change("ended");
          }}
          onTimeUpdate={(e) => update(e.currentTarget.currentTime)}
          onRateChange={(e) => speed(e.currentTarget.playbackRate)}
        >
          {track && (
            <track
              ref={captionsTrack}
              kind="captions"
              label="Captions"
              src={track}
            />
          )}
        </video>
        {inline && (
          <p className="fr-vcap" aria-hidden={ios || !cue} aria-live="off">
            {cue}
          </p>
        )}
        {ios && status === "rest" && (
          <div className="fr-vctl">
            <div className="fr-vcenter">
              <button
                type="button"
                className="fr-vmain"
                aria-label={`Play ${name}`}
                onClick={toggle}
              >
                <PlayIcon size={30} aria-hidden />
              </button>
            </div>
          </div>
        )}
        {!ios && (
          <div className="fr-vctl">
            <button
              type="button"
              className="fr-surface"
              aria-label={visible ? "Hide controls" : "Show controls"}
              onClick={() => {
                if (status === "rest") toggle();
                else if (visible && playing) reveal(false);
                else controls();
              }}
              onFocus={() => {
                if (document.documentElement.dataset.input === "keyboard")
                  controls();
              }}
            />
            {full && (
              <div className="fr-vtop">
                <button
                  type="button"
                  className="fr-vbtn"
                  aria-label="Exit full screen"
                  onClick={() => expand(false)}
                >
                  <ArrowLeftIcon size={24} />
                </button>
                <b>{name}</b>
              </div>
            )}
            <div className="fr-vcenter">
              <button
                className="fr-vskip"
                type="button"
                aria-label="Back 10 seconds"
                onClick={() => seek(time - 10)}
              >
                <RotateCcwIcon size={28} />
                <i>10</i>
              </button>
              <button
                className="fr-vmain"
                type="button"
                aria-label={`${verb} ${name}`}
                aria-busy={waiting}
                onClick={toggle}
              >
                <Main className={waiting ? "spin" : undefined} size={32} />
              </button>
              <button
                className="fr-vskip"
                type="button"
                aria-label="Forward 10 seconds"
                disabled={ended}
                onClick={() => seek(time + 10)}
              >
                <RotateCwIcon size={28} />
                <i>10</i>
              </button>
            </div>
            <div className="fr-vbar">
              <small>{clock(time)}</small>
              <input
                type="range"
                min={0}
                step={0.1}
                max={duration || 1}
                value={duration ? time : 0}
                disabled={!duration}
                aria-label="Playback position"
                aria-valuetext={
                  duration
                    ? `${clock(time)} of ${clock(duration)}`
                    : clock(time)
                }
                className="fr-vrange"
                style={{
                  ...{
                    "--p": duration ? `${(time / duration) * 100}%` : "0%",
                  },
                  minWidth: 0,
                }}
                onChange={(e) => seek(e.currentTarget.valueAsNumber)}
              />
              <span className="fr-time-dot" aria-hidden>
                ·
              </span>
              <small>
                {ended && duration ? (
                  <>
                    {clock(duration)}
                    <span className="sr-only"> total</span>
                  </>
                ) : duration ? (
                  `−${clock(Math.floor(duration) - Math.floor(time))}`
                ) : (
                  "–:––"
                )}
              </small>
              {track && (
                <button
                  className="fr-vbtn"
                  type="button"
                  aria-label="Captions"
                  aria-pressed={cc}
                  onClick={() => {
                    captions(!cc);
                    controls();
                  }}
                >
                  <CaptionsIcon size={22} />
                </button>
              )}
              <button
                className="fr-vbtn"
                type="button"
                aria-label={`Playback speed, ${rate}×`}
                onClick={() => {
                  controls();
                  ui.show(
                    "Playback speed",
                    <div className="fr-actions">
                      {[0.5, 1, 1.25, 1.5, 2].map((n) => (
                        <Row
                          className="fr-row"
                          key={n}
                          label={n === 1 ? "1× (Normal)" : `${n}×`}
                          selected={n === rate}
                          onClick={() => {
                            if (video.current) video.current.playbackRate = n;
                            ui.close();
                            controls();
                          }}
                        />
                      ))}
                    </div>,
                  );
                }}
              >
                <GaugeIcon size={22} />
              </button>
              <button
                className="fr-vbtn"
                type="button"
                aria-label={full ? "Exit full screen" : "Full screen"}
                onClick={() => {
                  expand(!full);
                  controls();
                }}
              >
                <Full size={22} />
              </button>
            </div>
          </div>
        )}
      </fieldset>
      {!full && <small className="fr-vmeta">{meta}</small>}
    </div>
  );
}
