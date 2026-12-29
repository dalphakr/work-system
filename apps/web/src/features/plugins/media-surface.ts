import { z } from "zod";
import { CommandError, parseCommandInput } from "../../api.ts";
import { isIPad } from "../../ipad/platform.ts";
import { workspaceOrigin } from "../../registered-workspaces.ts";
import type { WidgetStateStore } from "./widget-state";

const playback = z.object({
  type: z.literal("media"),
  time: z.number().nonnegative().finite(),
  rate: z.number().min(0.0625).max(16),
  volume: z.number().min(0).max(1),
  muted: z.boolean(),
});

const bounds = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().nonnegative(),
    height: z.number().finite().nonnegative(),
  })
  .strict();
const request = z.union([
  z.object({ uri: z.string(), bounds: z.null() }).strict(),
  z
    .object({ uri: z.string(), kind: z.enum(["audio", "video"]), bounds })
    .strict(),
]);
type File = { name: string; resourceUri: string };
type MediaState = {
  uri: string;
  state: "error" | "loaded";
  width?: number;
  height?: number;
};
type Ticket = { url: string; expiresAt: string };

export function serverMediaPath(
  ticket: string,
  origins: readonly string[],
  gateway?: string,
  tablet = false,
) {
  const url = new URL(ticket);
  return origins.includes(url.origin) &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    (/^\/api\/plugin-media\/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(
      url.pathname,
    ) ||
      (url.origin === gateway &&
        (tablet
          ? /^\/api\/local-media\/[a-f0-9]{64}$/
          : /^\/api\/local-media\/[\w-]{43}$/
        ).test(url.pathname)))
    ? url.pathname
    : undefined;
}

function audioPlayerControls(audio: HTMLMediaElement) {
  const controls = document.createElement("div");
  controls.className = "absolute flex flex-col";
  audio.className = "block min-h-0 w-full flex-1";
  const label = document.createElement("label");
  label.className =
    "flex h-6 max-h-2/5 items-center gap-2 px-2 text-xs text-foreground";
  label.textContent = "Volume";
  const range = document.createElement("input");
  range.type = "range";
  range.min = "0";
  range.max = "100";
  range.step = "1";
  range.className = "min-w-0 flex-1 accent-primary";
  const sync = () => {
    range.value = String(audio.muted ? 0 : Math.round(audio.volume * 100));
    range.setAttribute("aria-valuetext", range.value + "%");
  };
  range.oninput = () => {
    if (!controls.isConnected) return;
    audio.volume = range.valueAsNumber / 100;
    if (audio.volume > 0) audio.muted = false;
    sync();
  };
  audio.onvolumechange = sync;
  sync();
  label.append(range);
  controls.append(audio, label);
  return controls;
}

/** The iframe owns layout; only the native player holding this view's authenticated URL lives in the host. */
export function mediaSurface(
  frame: HTMLIFrameElement,
  file: File,
  notify: (state: MediaState) => void,
  location?: WidgetStateStore,
) {
  const kind = /\.(mp4|webm|mov|m4v)$/i.test(file.name)
    ? "video"
    : /\.(mp3|wav|m4a|ogg|flac)$/i.test(file.name)
      ? "audio"
      : undefined;
  let issued: { path: string; expires: number } | undefined;
  let player: HTMLMediaElement | undefined;
  // Swapping src resets the player before the next metadata arrives. Keep the
  // last usable position across overlapping renewals of this file only.
  let restoring: { time: number; playing: boolean; rate: number } | undefined;
  let audioControls: HTMLDivElement | undefined;
  let releaseTicket: (() => void) | undefined;
  // Only player settings are saved. Restoration requires a new live ticket
  // for this visit and never starts playback on its own.
  function remember(element: HTMLMediaElement) {
    if (!location) return;
    let previous = "";
    const update = () => {
      if (player !== element || restoring || !element.readyState || !issued)
        return;
      const state = playback.safeParse({
        type: "media",
        time: element.ended ? 0 : element.currentTime,
        rate: element.playbackRate,
        volume: element.volume,
        muted: element.muted,
      }).data;
      if (!state || JSON.stringify(state) === previous) return;
      previous = JSON.stringify(state);
      location.save(state);
    };
    element.ontimeupdate = update;
    element.onpause = update;
    element.onseeked = update;
    element.onratechange = update;
    const controls = element.onvolumechange;
    element.onvolumechange = (event) => {
      controls?.call(element, event);
      update();
    };
  }
  function clear() {
    restoring = undefined;
    if (!player) return;
    player.onerror = null;
    player.onloadedmetadata = null;
    player.ontimeupdate =
      player.onpause =
      player.onseeked =
      player.onratechange =
        null;
    player.onvolumechange = null;
    player.pause();
    player.removeAttribute("src");
    player.load();
    player.remove();
    audioControls?.remove();
    audioControls = undefined;
    player = undefined;
  }
  function invalidate() {
    releaseTicket?.();
    releaseTicket = undefined;
    issued = undefined;
    clear();
  }
  return {
    ticket(uri: string, ticket: Ticket, signal: AbortSignal) {
      if (uri !== file.resourceUri || !kind) return false;
      const path = serverMediaPath(
        ticket.url,
        [window.location.origin, workspaceOrigin()],
        isIPad() || file.resourceUri.startsWith("ws-file://")
          ? window.location.origin
          : undefined,
        isIPad(),
      );
      if (!path || signal.aborted) return false;
      const expires = Date.parse(ticket.expiresAt);
      releaseTicket?.();
      issued = { path, expires };
      const timer = window.setTimeout(
        invalidate,
        Math.max(0, expires - Date.now()),
      );
      signal.addEventListener("abort", invalidate, { once: true });
      releaseTicket = () => {
        window.clearTimeout(timer);
        signal.removeEventListener("abort", invalidate);
      };
      return true;
    },
    show(params: unknown) {
      const input = parseCommandInput(request, params);
      if (input.uri !== file.resourceUri || !frame.isConnected)
        throw new CommandError("forbidden", "Media unavailable.", 403);
      if (!input.bounds) {
        clear();
        return {};
      }
      if (!issued || issued.expires <= Date.now() || input.kind !== kind)
        throw new CommandError(
          "forbidden",
          "The media ticket is unavailable.",
          403,
        );
      const container = frame.parentElement;
      if (container?.dataset.slot !== "plugin-media-surface")
        throw new Error("The media surface closed.");
      if (!player) {
        player = document.createElement(input.kind);
        player.dataset.slot = "plugin-media-player";
        player.setAttribute("aria-label", file.name);
        player.className = "absolute object-contain";
        player.controls = true;
        player.preload = "metadata";
        if (player instanceof HTMLVideoElement) player.playsInline = true;
        if (input.kind === "audio") {
          audioControls = audioPlayerControls(player);
          container.append(audioControls);
        } else container.append(player);
        remember(player);
      }
      const { x, y, width, height } = input.bounds;
      Object.assign((audioControls ?? player).style, {
        left: x + "px",
        top: y + "px",
        width: Math.min(frame.clientWidth, width) + "px",
        height: Math.min(frame.clientHeight, height) + "px",
      });
      if (player.getAttribute("src") === issued.path) return {};
      const element = player;
      if (element.getAttribute("src") && !restoring) {
        restoring = {
          time: element.currentTime,
          playing: !element.paused && !element.ended,
          rate: element.playbackRate,
        };
      }
      const path = issued.path;
      element.onloadedmetadata = () => {
        if (element !== player || element.getAttribute("src") !== path) return;
        const resume = restoring;
        restoring = undefined;
        if (resume) {
          if (resume.time > 0) element.currentTime = resume.time;
          element.playbackRate = resume.rate;
          if (resume.playing) void element.play().catch(() => {});
        } else if (location) {
          const saved = playback.safeParse(location.read()).data;
          if (saved) {
            element.muted = saved.muted;
            element.volume = saved.volume;
            element.playbackRate = saved.rate;
            if (saved.time > 0 && saved.time < element.duration)
              element.currentTime = saved.time;
          }
        }
        notify({
          uri: input.uri,
          state: "loaded",
          ...(element instanceof HTMLVideoElement && {
            width: element.videoWidth,
            height: element.videoHeight,
          }),
        });
      };
      element.onerror = () => {
        if (element !== player || element.getAttribute("src") !== path) return;
        clear();
        notify({ uri: input.uri, state: "error" });
      };
      element.setAttribute("src", issued.path);
      return {};
    },
    invalidate,
  };
}
