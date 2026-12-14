import {
  AudioFileView,
  ImageFileView,
  type ImageFileViewProps,
  PdfFileView,
  type PdfFileViewProps,
  VideoFileView,
} from "@work-system/ui/patterns/files/file-views";
import {
  type ComponentProps,
  type ReactNode,
  useEffectEvent,
  useLayoutEffect,
  useRef,
} from "react";

export type PlayableResource = {
  kind: "audio" | "video";
  /** Stable across URL renewals for one authorized resource, source and ref in this frame. */
  sourceId: string;
  /** The current PB-15 URL. The bridge owns issuance and invalidation. */
  src: string;
};

export type ViewerReadError = Pick<PlayableResource, "sourceId" | "src">;
type MediaResource =
  | PlayableResource
  | ({ kind: "image"; sourceId: string } & ImageFileViewProps);

/** The package decodes PDF pages and obtains authorized media URLs over the ordinary plugin bridge. */
export type ViewerResource =
  | ({
      kind: "pdf";
      /** Identifies the document, its source and revision; a change starts a new scroll context. */
      sourceId: string;
      page?: number;
    } & PdfFileViewProps)
  | MediaResource;

export type PluginViewerBodyProps = {
  entry: "file" | "preview";
  /** Pass null on read-access loss, including while an older URL request is still in flight. */
  resource: ViewerResource | null;
  /** An image or player failed to read its current URL. The package decides how to recover. */
  onReadError?: (failure: ViewerReadError) => void;
  /** The package's shared PB-11 control bindings for a Preview image. */
  imageActions?: Pick<
    ComponentProps<"button">,
    | "onClick"
    | "onAuxClick"
    | "onKeyDown"
    | "onContextMenu"
    | "onPointerDown"
    | "onPointerMove"
    | "onPointerUp"
    | "onPointerCancel"
    | "onPointerLeave"
    | "onBlur"
  >;
};

function PdfBody({
  pages,
  page = 1,
  onUserPageChange,
  entry,
}: PdfFileViewProps & {
  page?: number;
  entry: PluginViewerBodyProps["entry"];
}) {
  const root = useRef<HTMLDivElement>(null);
  const selected = Math.min(Math.max(page, 1), pages.length);
  // FV-08: move only the PDF's scroller. An enclosing frame keeps its position.
  useLayoutEffect(() => {
    if (entry !== "file") return;
    const items =
      root.current?.querySelectorAll<HTMLElement>("[data-pdf-page]");
    const first = items?.[0];
    const target = items?.[selected - 1];
    const scroller = first?.parentElement;
    if (!items || !first || !target || !scroller) return;
    let restoring = true;
    const restore = () => {
      if (!restoring) return;
      scroller.scrollTop =
        target.getBoundingClientRect().top - first.getBoundingClientRect().top;
    };
    restore();
    if (selected === 1) return;

    // A package can decode and size the preceding pages after the first layout.
    const observer = new ResizeObserver(restore);
    for (const item of items) {
      observer.observe(item);
      if (item === target) break;
    }
    observer.observe(scroller);
    const inputs = ["wheel", "pointerdown", "keydown"] as const;
    const stopRestoring = () => {
      restoring = false;
      observer.disconnect();
      for (const input of inputs)
        scroller.removeEventListener(input, stopRestoring);
    };
    for (const input of inputs)
      scroller.addEventListener(input, stopRestoring, { passive: true });
    return stopRestoring;
  }, [entry, selected]);
  if (entry === "preview") {
    return (
      <div
        data-slot="pdf-preview-page"
        data-page={selected}
        className="flex size-full items-center justify-center overflow-hidden bg-muted *:block *:size-full *:object-contain"
      >
        {pages[selected - 1]}
      </div>
    );
  }
  return (
    <div
      ref={root}
      className="flex min-h-0 min-w-0 flex-1 flex-col [&_[data-pdf-page]>:is(canvas,img)]:h-auto [&_[data-pdf-page]>:is(canvas,img)]:w-full"
    >
      <PdfFileView
        pages={pages}
        restorePage={selected}
        onUserPageChange={onUserPageChange}
      />
    </div>
  );
}

function MediaBody({
  entry,
  resource,
  imageActions,
  onReadError,
}: {
  entry: PluginViewerBodyProps["entry"];
  resource: MediaResource;
  imageActions: PluginViewerBodyProps["imageActions"];
  onReadError: PluginViewerBodyProps["onReadError"];
}) {
  const root = useRef<HTMLDivElement>(null);
  const pendingTime = useRef<number | undefined>(undefined);
  const { sourceId, src } = resource;
  const reportReadError = useEffectEvent((failure: ViewerReadError) => {
    if (failure.sourceId === sourceId && failure.src === src)
      onReadError?.(failure);
  });

  useLayoutEffect(() => {
    const media = root.current?.querySelector<
      HTMLMediaElement | HTMLImageElement
    >("audio, video, img");
    if (!media) return;
    let active = true;
    const handleError = () => {
      if (
        !active ||
        media.getAttribute("src") !== src ||
        (media.currentSrc && media.currentSrc !== media.src)
      )
        return;
      // load() resets MediaError. A queued event alone is not a failure of the new URL.
      if ("error" in media) {
        if (!media.error || media.error.code === media.error.MEDIA_ERR_ABORTED)
          return;
      } else if (!media.complete || media.naturalWidth !== 0) return;
      active = false;
      reportReadError({ sourceId, src });
    };
    media.addEventListener("error", handleError);
    return () => {
      active = false;
      media.removeEventListener("error", handleError);
    };
  }, [sourceId, src]);

  // Keep React from changing src before we can read the outgoing player's live state.
  useLayoutEffect(() => {
    const player =
      root.current?.querySelector<HTMLMediaElement>("audio, video");
    if (!player) return;
    const replacing = player.hasAttribute("src");
    const resume = replacing && !player.paused && !player.ended;
    const speed = player.playbackRate;
    if (replacing) pendingTime.current ??= player.currentTime;

    const video = root.current?.querySelector("video");
    function rememberIntrinsicSize() {
      if (video?.videoWidth && video.videoHeight) {
        video.width = video.videoWidth;
        video.height = video.videoHeight;
      }
    }
    function restoreTime() {
      if (
        !player ||
        player.readyState < player.HAVE_METADATA ||
        player.currentSrc !== player.src
      )
        return;
      const time = pendingTime.current;
      pendingTime.current = undefined;
      if (time !== undefined && time > 0) {
        player.currentTime = Number.isFinite(player.duration)
          ? Math.min(time, player.duration)
          : time;
      }
      rememberIntrinsicSize();
    }
    player.addEventListener("loadedmetadata", restoreTime);
    player.src = src;
    player.load();
    // Native volume and mute stay on this same element. load() can reset its playback rate.
    player.playbackRate = speed;
    // Request continuation now so a user pause during loading cancels it normally.
    if (resume)
      void player.play().catch(() => {
        // A superseded load or browser playback policy can cancel this request.
      });
    return () => player.removeEventListener("loadedmetadata", restoreTime);
  }, [src]);

  useLayoutEffect(() => {
    const player =
      root.current?.querySelector<HTMLMediaElement>("audio, video");
    return () => {
      pendingTime.current = undefined;
      if (!player) return;
      player.pause();
      player.removeAttribute("src");
      player.load();
    };
  }, []);

  let content: ReactNode;
  if (resource.kind === "image") {
    content =
      entry === "file" ? (
        <ImageFileView {...resource} />
      ) : (
        <button
          type="button"
          aria-label={resource.name}
          {...imageActions}
          className="flex size-full items-start justify-center outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <img
            src={resource.src}
            alt={resource.name}
            width={resource.width}
            height={resource.height}
            className="block h-auto max-h-full w-auto max-w-full object-contain"
          />
        </button>
      );
  } else if (resource.kind === "audio") {
    content = <AudioFileView src="" />;
  } else if (entry === "file") {
    content = <VideoFileView src="" />;
  } else {
    content = (
      // biome-ignore lint/a11y/useMediaCaption: project videos may have no caption track.
      <video
        controls
        playsInline
        preload="metadata"
        className="m-auto block h-auto max-h-full w-auto max-w-full object-contain"
      />
    );
  }
  return (
    <div ref={root} className="contents">
      {content}
    </div>
  );
}

/** Mount inside the PDF or Media package's iframe for PE-01. The host supplies its normal tab or widget around that iframe. */
export function PluginViewerBody({
  entry,
  resource,
  imageActions,
  onReadError,
}: PluginViewerBodyProps) {
  if (!resource) return null;
  if (resource.kind === "pdf")
    return (
      <PdfBody
        key={resource.sourceId}
        entry={entry}
        pages={resource.pages}
        page={resource.page}
        onUserPageChange={resource.onUserPageChange}
      />
    );
  return resource.src ? (
    <MediaBody
      key={`${entry}:${resource.kind}:${resource.sourceId}`}
      entry={entry}
      resource={resource}
      imageActions={imageActions}
      onReadError={onReadError}
    />
  ) : null;
}
