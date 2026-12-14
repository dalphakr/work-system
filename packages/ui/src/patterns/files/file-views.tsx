import { cn } from "@work-system/ui/lib/utils";
import {
  type PointerEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { formatFileSize } from "./file-format";

// The built-in views of images, PDFs, audio, and video (06 형식별 본문). Since
// P-061 they are the screens of the built-in plugins of 07, so they also open
// in read-only attachment tabs. Each fills the remaining height.

export type ImageFileViewProps = {
  src: string;
  /** File name, for the image's alt text. */
  name: string;
  /** Size of the original image in pixels. */
  width: number;
  height: number;
  /** File size in bytes. */
  size: number;
};

/** FV-04: fitted to the body and never enlarged. A click switches to the original size and back. */
export function ImageFileView({
  src,
  name,
  width,
  height,
  size,
}: ImageFileViewProps) {
  const [actualSize, setActualSize] = useState(false);
  return (
    <div
      data-slot="file-image"
      className="flex min-h-0 flex-1 flex-col bg-muted"
    >
      <div
        className={cn(
          "flex min-h-0 flex-1 overflow-auto p-6",
          !actualSize && "items-center justify-center",
        )}
      >
        <button
          type="button"
          aria-label={actualSize ? "Fit to window" : "Show actual size"}
          className={cn(
            "shrink-0 outline-hidden focus-visible:ring-3 focus-visible:ring-ring",
            actualSize
              ? "m-auto cursor-zoom-out"
              : "flex max-h-full max-w-full cursor-zoom-in",
          )}
          onClick={() => setActualSize(!actualSize)}
        >
          <img
            src={src}
            alt={name}
            width={width}
            height={height}
            className={cn(
              "block",
              actualSize
                ? "max-w-none"
                : "h-auto max-h-full w-auto max-w-full object-contain",
            )}
          />
        </button>
      </div>
      <p className="shrink-0 pb-3 text-center text-xs text-muted-foreground">
        {width} × {height} · {formatFileSize(size)}
      </p>
    </div>
  );
}

export type PdfFileViewProps = {
  /** One element per page, such as a canvas. Each fills the body width. */
  pages: ReactNode[];
  /** Page requested by the File location. A new restoration ends the previous scroll gesture. */
  restorePage?: number;
  /** The new 1-based current page after user scrolling in File. */
  onUserPageChange?: (page: number) => void;
};

// Also expire an input that produced no scroll, e.g. PageUp at the start.
const pdfScrollIdleMs = 200;
const pdfScrollKeys = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

function pdfPageAtMiddle(scroller: HTMLElement) {
  const middle =
    scroller.getBoundingClientRect().top + scroller.clientHeight / 2;
  const pageElements = scroller.querySelectorAll("[data-pdf-page]");
  let current = 1;
  pageElements.forEach((page, index) => {
    if (page.getBoundingClientRect().top <= middle) current = index + 1;
  });
  return current;
}

/** FV-05: every page at the body width, one under another, with the current page at the bottom right. */
export function PdfFileView({
  pages,
  restorePage,
  onUserPageChange,
}: PdfFileViewProps) {
  const [currentPage, setCurrentPage] = useState(1);
  const displayedPosition = useRef({ top: 0, page: 1, restorePage });
  const restoringTo = useRef(restorePage);
  const userScroll = useRef<{
    top: number;
    page: number;
    deadline: number;
    moved: boolean;
  } | null>(null);

  // The parent can restore a different page of the same mounted document.
  useLayoutEffect(() => {
    userScroll.current = null;
    restoringTo.current = restorePage;
  }, [restorePage]);

  function startUserScroll(scroller: HTMLElement, wheelDeltaY = 0) {
    if (!onUserPageChange) return;
    const now = performance.now();
    const active = userScroll.current;
    if (active && now <= active.deadline) {
      // More than one wheel or drag event may precede the corresponding scroll.
      active.deadline = now + pdfScrollIdleMs;
      active.moved = false;
      return;
    }
    const live = { top: scroller.scrollTop, page: pdfPageAtMiddle(scroller) };
    const displayed = displayedPosition.current;
    const direction = Math.sign(wheelDeltaY);
    // A wheel's default movement can precede its handler. Only attribute the
    // pending scroll to it when both offset and page moved in its direction.
    const movedBeforeWheel =
      direction !== 0 &&
      displayed.restorePage === restorePage &&
      (restoringTo.current === undefined ||
        displayed.page === restoringTo.current) &&
      Math.sign(live.top - displayed.top) === direction &&
      Math.sign(live.page - displayed.page) === direction;
    const { top, page } = movedBeforeWheel ? displayed : live;
    userScroll.current = {
      top,
      page,
      deadline: now + pdfScrollIdleMs,
      moved: false,
    };
  }

  function trackPointerScroll(event: PointerEvent<HTMLElement>) {
    if (
      !event.defaultPrevented &&
      (event.buttons & 1) !== 0 &&
      (event.pointerType !== "mouse" || event.target === event.currentTarget)
    ) {
      startUserScroll(event.currentTarget);
    }
  }

  function updateCurrentPage(scroller: HTMLElement) {
    const current = pdfPageAtMiddle(scroller);
    const top = scroller.scrollTop;
    displayedPosition.current = { top, page: current, restorePage };
    setCurrentPage(current);

    const active = userScroll.current;
    if (!onUserPageChange || active === null || pages.length === 0) return;
    const now = performance.now();
    if (now > active.deadline) {
      userScroll.current = null;
      return;
    }
    if (top === active.top) return;
    restoringTo.current = undefined;
    active.top = top;
    active.moved = true;
    active.deadline =
      "onscrollend" in scroller ? Infinity : now + pdfScrollIdleMs;
    if (current === active.page) return;
    active.page = current;
    onUserPageChange(current);
  }

  return (
    <div data-slot="file-pdf" className="relative flex min-h-0 flex-1 flex-col">
      <section
        aria-label="PDF pages"
        tabIndex={onUserPageChange ? 0 : undefined}
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto bg-muted p-4 outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onWheel={(event) => {
          if (!event.defaultPrevented && !event.ctrlKey && event.deltaY !== 0)
            startUserScroll(event.currentTarget, event.deltaY);
        }}
        onKeyDown={(event) => {
          if (
            event.target === event.currentTarget &&
            !event.defaultPrevented &&
            pdfScrollKeys.has(event.key)
          )
            startUserScroll(event.currentTarget);
        }}
        onPointerDown={trackPointerScroll}
        onPointerMove={trackPointerScroll}
        onScroll={(event) => updateCurrentPage(event.currentTarget)}
        onScrollEnd={() => {
          // A queued scrollend for the restore may arrive just after new input.
          if (userScroll.current?.moved) userScroll.current = null;
        }}
      >
        {pages.map((page, index) => (
          <div
            // Pages keep their order.
            key={index}
            data-pdf-page
            className="w-full shrink-0 bg-background shadow-sm"
          >
            {page}
          </div>
        ))}
      </section>
      <p className="absolute right-4 bottom-4 rounded-md bg-background px-2 py-1 text-xs text-muted-foreground shadow-sm ring-1 ring-border">
        {currentPage} / {pages.length}
      </p>
    </div>
  );
}

/** FV-06: a player in the middle of the body. It never plays on its own. */
export function AudioFileView({ src }: { src: string }) {
  return (
    <div
      data-slot="file-audio"
      className="flex min-h-0 flex-1 items-center justify-center p-6"
    >
      {/* biome-ignore lint/a11y/useMediaCaption: project files carry no captions. */}
      <audio controls src={src || undefined} className="w-full max-w-120" />
    </div>
  );
}

/** FV-06: the video shrinks to fit the body. It never plays on its own. */
export function VideoFileView({ src }: { src: string }) {
  return (
    <div
      data-slot="file-video"
      className="flex min-h-0 flex-1 items-center justify-center p-6"
    >
      {/* biome-ignore lint/a11y/useMediaCaption: project files carry no captions. */}
      <video
        controls
        src={src || undefined}
        className="max-h-full max-w-full"
      />
    </div>
  );
}
