import {
  ArrowRightIcon,
  DownloadIcon,
  FileXIcon,
  RotateCwIcon,
  SearchIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react";
import {
  getDocument,
  PasswordResponses,
  type PDFDocumentProxy,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import "pdfjs-dist/legacy/build/pdf.worker.min.mjs";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useOpenLink } from "../reader-navigation";
import { Loading, Problem } from "../ui";
import { useScreenState } from "../workspace";
import type { FileAction } from "./actions";
import { type Match, pageMatches, pdfSearchTerm } from "./find";
import { FindDock, GoToPage, PagePill, Password } from "./pdf-controls";
import { pageLayout } from "./pdf-layout";
import { content, PdfPage } from "./pdf-page";
import {
  isDoubleTap,
  type PaperTap,
  type PdfView,
  pageStart,
  reflowTop,
} from "./pdf-viewport";
import { useReaderSurface } from "./reader-surface";
import "./pdf.css";

type Challenge = { resume: (password: string) => void; wrong: boolean };
type Tools = {
  setTools: (items: FileAction[] | undefined) => void;
  name: string;
};
type Results = {
  filter: string;
  matches: Match[];
  pages: Map<number, Match[]>;
  error?: unknown;
};

function useFind(doc: PDFDocumentProxy) {
  const [filter, change] = useState("");
  const edit = useCallback((s: string) => change(pdfSearchTerm(s)), []);
  const [result, found] = useState<Results>();
  const [index, setIndex] = useState(0);
  const cache = useMemo(() => new Map<number, string>(), [doc]);
  useEffect(() => {
    setIndex(0);
    found(undefined);
    if (!filter) return;
    let disposed = false;
    const pages = new Map<number, Match[]>();
    const matches: Match[] = [];
    const scan = async () => {
      for (let n = 1; n <= doc.numPages; n++) {
        let text = cache.get(n);
        if (text === undefined) {
          const page = await doc.getPage(n);
          if (disposed) return;
          const runs = await content(page);
          if (disposed) return;
          text = runs
            .map((t) => t.str.normalize() + (t.hasEOL ? " " : ""))
            .join("");
          if (cache.size < 256 && text.length <= 32768) cache.set(n, text);
        }
        const hits = pageMatches(text, filter, n);
        if (hits.length) pages.set(n, hits);
        for (const hit of hits) matches.push(hit);
        if (n % 12 === 0)
          await new Promise((resolve) => setTimeout(resolve, 0));
        if (disposed) return;
      }
      found({ filter, pages, matches });
    };
    const timer = setTimeout(() => {
      void scan().catch((error) => {
        if (!disposed) found({ filter, pages: new Map(), matches: [], error });
      });
    }, 230);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [doc, cache, filter]);
  const ready = result?.filter === filter ? result : undefined;
  const count = ready?.matches.length ?? 0;
  return {
    current: ready?.matches[index],
    pages: ready?.pages,
    error: ready?.error,
    props: {
      count,
      index,
      pending: Boolean(filter && !ready),
      failed: !!ready?.error,
      move: (by: number) => {
        if (count) setIndex((i) => (i + by + count) % count);
      },
      change: edit,
    },
  };
}

function Reader({
  doc,
  initial,
  setTools,
}: Tools & { doc: PDFDocumentProxy; initial: number }) {
  const [page, select] = useScreenState("pdf.page", initial);
  const start = useRef(Math.max(1, Math.min(page, doc.numPages)));
  const activePage = useRef(start.current);
  const [turn, rotate] = useScreenState("pdf.rotate", 0);
  const [zoom, scale] = useScreenState("pdf.zoom", 1);
  const [dock, setDock] = useState<"find" | "go">();
  useReaderSurface(dock ? undefined : "media");
  const port = useRef<HTMLDivElement>(null);
  const stack = useRef<HTMLDivElement>(null);
  const showCue = zoom === 1 && !dock;
  const [width, size] = useState(0);
  const [ratios, setRatios] = useState(() => new Map<number, number>());
  const measure = useCallback((number: number, ratio: number) => {
    if (Number.isFinite(ratio) && ratio > 0)
      setRatios((prev) =>
        prev.get(number) === ratio ? prev : new Map(prev).set(number, ratio),
      );
  }, []);
  const layout = useMemo(
    () => pageLayout(doc.numPages, width * zoom, turn, ratios),
    [doc.numPages, width, zoom, turn, ratios],
  );
  const anchor = useRef<
    | {
        n: number;
        clientY: number;
        left: number;
        fraction: number;
        horizontal: number;
      }
    | undefined
  >(undefined);
  const previous = useRef<PdfView | undefined>(undefined);
  const overview = useRef<PdfView | undefined>(undefined);
  const requested = useRef<number | undefined>(undefined);
  const [range, setRange] = useState({
    first: start.current,
    last: start.current,
  });
  const { current, pages, error, props } = useFind(doc);
  const track = useCallback(() => {
    const frame = port.current;
    const paper = stack.current;
    if (!frame || !paper || !layout.width) return;
    const inset = paper.offsetTop;
    const top = frame.scrollTop;
    const y = top - inset;
    const { first, last, current } = layout.windowAt(
      y,
      frame.clientHeight,
      activePage.current,
    );
    previous.current = {
      layout,
      page: current,
      zoom,
      top,
      left: frame.scrollLeft,
      inset,
    };
    activePage.current = current;
    // The soft edge starts only once paper has scrolled under the notice.
    if (
      document.documentElement.hasAttribute("data-apple") &&
      frame.previousElementSibling?.classList.contains("fr-notice-dock")
    ) {
      const depth = Math.max(
        0,
        Math.min(y - layout.top(1), frame.clientHeight),
      );
      if (frame.style.getPropertyValue("--pdf-overlap") !== `${depth}px`)
        frame.style.setProperty("--pdf-overlap", `${depth}px`);
    }
    setRange((old) =>
      old.first === first && old.last === last ? old : { first, last },
    );
    select(current);
  }, [layout, select, zoom]);
  const jump = useCallback(
    (number: number) => {
      const frame = port.current;
      if (!frame || !layout.width) return;
      activePage.current = number;
      frame.scrollTop = pageStart(
        layout,
        number,
        stack.current?.offsetTop ?? 0,
      );
      frame.scrollLeft = 0;
      track();
    },
    [layout, track],
  );
  const link = useOpenLink();
  const onOpen = useRef<(href: string | number) => void>(() => {});
  onOpen.current = (href) =>
    typeof href === "number" ? jump(href) : link(href);
  const open = useCallback((href: string | number) => onOpen.current(href), []);
  useLayoutEffect(() => {
    const frame = port.current;
    if (!frame) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const next = Math.max(1, entry.contentRect.width - 24);
      if (next !== width) size(next);
      else track();
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [track, width]);
  useLayoutEffect(() => {
    const frame = port.current;
    if (!layout.width || !frame || !stack.current) return;
    const inset = dock ? 0 : stack.current.offsetTop;
    const old = previous.current;
    const target = requested.current;
    requested.current = undefined;
    const focus = anchor.current;
    anchor.current = undefined;
    if (!old || target !== undefined || old.layout.turn !== turn) {
      overview.current = undefined;
      jump(target ?? activePage.current);
      return;
    }
    if (old.zoom === 1 && zoom > 1) overview.current = old;
    if (old.zoom > 1 && zoom === 1) {
      const saved = overview.current;
      overview.current = undefined;
      if (!saved || saved.page !== old.page) {
        jump(old.page);
        return;
      }
      frame.scrollTop = reflowTop(saved, layout, inset);
      frame.scrollLeft = 0;
    } else if (focus) {
      frame.scrollTop =
        inset +
        layout.top(focus.n) +
        focus.fraction * layout.height(focus.n) -
        (focus.clientY - frame.getBoundingClientRect().top);
      frame.scrollLeft = 12 + focus.horizontal * layout.width - focus.left;
    } else {
      frame.scrollTop = reflowTop(old, layout, inset);
      frame.scrollLeft = old.left * (layout.width / old.layout.width);
    }
    track();
  }, [layout, track, jump, turn, zoom, dock]);
  useEffect(() => {
    const frame = port.current;
    const paper = stack.current;
    if (!frame || !paper || !layout.width) return;
    const zoomAt = (next: number, x: number, y: number) => {
      if (next === zoom) return;
      const bounds = frame.getBoundingClientRect();
      const left = x - bounds.left;
      const top = y - bounds.top;
      const yOnStack = frame.scrollTop + top - paper.offsetTop;
      const n = layout.at(yOnStack);
      anchor.current = {
        n,
        clientY: y,
        left,
        fraction: (yOnStack - layout.top(n)) / layout.height(n),
        horizontal: (frame.scrollLeft + left - 12) / layout.width,
      };
      scale(next);
    };
    let tap: PaperTap | undefined;
    const onClick = (event: MouseEvent) => {
      const first = tap;
      tap = undefined;
      if (
        !event.detail ||
        !(event.target instanceof Element) ||
        !event.target.closest(".m-pdf-paper") ||
        event.target.closest("a, button, input, [role=button]") ||
        window.getSelection()?.toString()
      )
        return;
      // Touch WebViews can emit two single clicks without a dblclick.
      if (event.detail === 2 || isDoubleTap(first, event))
        zoomAt(zoom > 1 ? 1 : 2, event.clientX, event.clientY);
      else
        tap = {
          timeStamp: event.timeStamp,
          clientX: event.clientX,
          clientY: event.clientY,
        };
    };
    let pinch:
      | { x: number; y: number; distance: number; next: number }
      | undefined;
    const touch = (event: TouchEvent) => {
      if (event.touches.length !== 2) return;
      const [a, b] = event.touches;
      if (
        !a ||
        !b ||
        !(a.target instanceof Element) ||
        !(b.target instanceof Element) ||
        !frame.contains(a.target) ||
        !frame.contains(b.target) ||
        a.target.closest("a, button, input") ||
        b.target.closest("a, button, input")
      )
        return;
      tap = undefined;
      if (event.cancelable) event.preventDefault();
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (!pinch) {
        pinch = {
          x: (a.clientX + b.clientX) / 2,
          y: (a.clientY + b.clientY) / 2,
          distance: Math.max(distance, 1),
          next: zoom,
        };
      } else {
        pinch.next = Math.max(
          1,
          Math.min(4, (zoom * distance) / pinch.distance),
        );
        const rect = frame.getBoundingClientRect();
        const x = pinch.x - rect.left + frame.scrollLeft;
        const y = pinch.y - rect.top + frame.scrollTop - paper.offsetTop;
        paper.style.transformOrigin = `${x}px ${y}px`;
        paper.style.transform = `scale(${pinch.next / zoom})`;
      }
    };
    const finish = (e?: TouchEvent) => {
      if (!pinch) return;
      paper.style.transform = "";
      if (e?.type === "touchend") zoomAt(pinch.next, pinch.x, pinch.y);
      pinch = undefined;
    };
    frame.addEventListener("click", onClick);
    frame.addEventListener("touchstart", touch, { passive: false });
    frame.addEventListener("touchmove", touch, { passive: false });
    frame.addEventListener("touchend", finish);
    frame.addEventListener("touchcancel", finish);
    return () => {
      finish();
      frame.removeEventListener("click", onClick);
      frame.removeEventListener("touchstart", touch);
      frame.removeEventListener("touchmove", touch);
      frame.removeEventListener("touchend", finish);
      frame.removeEventListener("touchcancel", finish);
    };
  }, [scale, layout, zoom]);
  const lastHit = useRef<Match | undefined>(undefined);
  useLayoutEffect(() => {
    const frame = port.current;
    if (current && frame && current !== lastHit.current) {
      // Selecting a result changes the reading page even when both sheets
      // fit the viewport. PdfPage brings the exact text into view.
      if (activePage.current !== current.page) jump(current.page);
    }
    lastHit.current = current;
  }, [current, jump, layout]);
  const close = useCallback(() => {
    // Dismiss WebKit's input accessory before unmounting the find field.
    const input = document.activeElement;
    if (
      input instanceof HTMLInputElement &&
      input.closest(".fr-dock")?.parentElement === port.current?.parentElement
    )
      input.blur();
    setDock(undefined);
    props.change("");
  }, [props.change]);
  useEffect(() => {
    if (dock !== "find") props.change("");
    if (!dock) return;
    const back = (event: Event) => {
      event.preventDefault();
      close();
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented)
        return;
      const target = event.target;
      const frame = port.current;
      if (!frame || !(target instanceof Element) || target.closest("dialog"))
        return;
      if (
        frame.contains(target) ||
        target.closest(".fr-dock")?.parentElement === frame.parentElement ||
        (target === document.body && !document.querySelector("dialog[open]"))
      )
        back(event);
    };
    window.addEventListener("reader-back", back);
    window.addEventListener("keydown", keyboard);
    return () => {
      window.removeEventListener("reader-back", back);
      window.removeEventListener("keydown", keyboard);
    };
  }, [dock, close, props.change]);
  useLayoutEffect(() => {
    setTools([
      {
        title: "Find in PDF",
        icon: SearchIcon,
        image: "magnifyingglass",
        run: () => setDock("find"),
      },
      {
        title: "Go to page",
        icon: ArrowRightIcon,
        image: "arrow.right",
        run: () => setDock("go"),
      },
      {
        title: "Zoom in",
        icon: ZoomInIcon,
        image: "plus.magnifyingglass",
        disabled: zoom >= 4,
        run: () => scale((value) => Math.min(4, value + 0.5)),
      },
      {
        title: "Zoom out",
        icon: ZoomOutIcon,
        image: "minus.magnifyingglass",
        disabled: zoom <= 1,
        run: () => scale((value) => Math.max(1, value - 0.5)),
      },
      {
        title: "Rotate",
        icon: RotateCwIcon,
        image: "rotate.right",
        run: () => rotate((value) => (value + 90) % 360),
      },
    ]);
    return () => setTools(undefined);
  }, [setTools, zoom, scale, rotate]);

  return (
    <>
      <div className="m-pdf-port" ref={port} onScroll={track}>
        {showCue && (
          <div
            className="fr-pdf-cue"
            data-last={page === doc.numPages || undefined}
          >
            <ZoomInIcon size="0.875rem" aria-hidden />
            Double-tap to zoom
          </div>
        )}
        {width > 0 && (
          <div
            ref={stack}
            className="fr-pdf-stack"
            style={{ width: layout.width + 24, height: layout.end }}
          >
            {Array.from({ length: range.last - range.first + 1 }, (_, i) => {
              const n = i + range.first;
              return (
                <PdfPage
                  key={n}
                  doc={doc}
                  number={n}
                  turn={turn}
                  width={layout.width}
                  height={layout.height(n)}
                  top={layout.top(n)}
                  measure={measure}
                  open={open}
                  hits={pages?.get(n)}
                  current={current?.page === n ? current : undefined}
                />
              );
            })}
          </div>
        )}
      </div>
      <Problem error={error} />
      {dock === "find" ? (
        <FindDock {...props} close={close} />
      ) : dock === "go" ? (
        <GoToPage
          current={page}
          count={doc.numPages}
          jump={(number) => {
            // Measure the destination with the restored cue and no page dock.
            requested.current = number;
          }}
          close={close}
        />
      ) : (
        width > 0 && (
          <PagePill
            port={port}
            current={page}
            count={doc.numPages}
            zoom={zoom}
            reset={() => scale(1)}
            find={() => setDock("find")}
            go={() => setDock("go")}
          />
        )
      )}
    </>
  );
}

export default function Pdf({
  bytes,
  page,
  save,
  pending,
  ...tools
}: Tools & {
  bytes: Uint8Array<ArrayBuffer>;
  page?: number;
  save: () => void;
  pending: boolean;
}) {
  const [doc, load] = useState<PDFDocumentProxy>();
  const [problem, fail] = useState<unknown>();
  const [challenge, request] = useState<Challenge>();
  useEffect(() => {
    let disposed = false;
    const asset = (folder: string) =>
      new URL(`./pdf/${folder}/`, document.baseURI).href;
    const task = getDocument({
      data: bytes.slice(),
      useWorkerFetch: false,
      cMapUrl: asset("cmaps"),
      standardFontDataUrl: asset("standard_fonts"),
      wasmUrl: asset("wasm"),
    });
    task.onPassword = (resume: Challenge["resume"], reason: number) => {
      if (!disposed)
        request({
          resume,
          wrong: reason === PasswordResponses.INCORRECT_PASSWORD,
        });
    };
    void task.promise
      .then((result) => {
        if (!disposed) load(result);
      })
      .catch((error) => {
        if (!disposed) fail(error);
      });
    return () => {
      disposed = true;
      void task.destroy();
    };
  }, [bytes]);
  if (problem)
    return (
      <div className="fr-state fr-pdf-damaged" role="alert">
        <FileXIcon size={24} strokeWidth={1.75} aria-hidden />
        <b>Couldn't open this PDF</b>
        <p>
          {tools.name} may be damaged, or it isn't a PDF. Save a copy to open it
          in another app.
        </p>
        <button
          className="fr-button"
          type="button"
          disabled={pending}
          onClick={save}
        >
          <DownloadIcon size={16} aria-hidden />
          Save a copy
        </button>
      </div>
    );
  if (challenge)
    return (
      <Password
        wrong={challenge.wrong}
        unlock={(password) => {
          challenge.resume(password);
          request(undefined);
        }}
      />
    );
  return doc ? (
    <Reader {...tools} doc={doc} initial={page ?? 1} />
  ) : (
    <Loading label="Opening PDF…" />
  );
}
