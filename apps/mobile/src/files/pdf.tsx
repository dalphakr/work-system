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
        top: number;
        left: number;
        fraction: number;
        horizontal: number;
      }
    | undefined
  >(undefined);
  const previous = useRef<typeof layout | undefined>(undefined);
  const [range, setRange] = useState({
    first: start.current,
    last: start.current,
  });
  const { current, pages, error, props } = useFind(doc);
  const track = useCallback(() => {
    const frame = port.current;
    if (!frame || !layout.width) return;
    const { first, last, current } = layout.windowAt(
      frame.scrollTop,
      frame.clientHeight,
      activePage.current,
    );
    activePage.current = current;
    setRange((old) =>
      old.first === first && old.last === last ? old : { first, last },
    );
    select(current);
  }, [layout, select]);
  const jump = useCallback(
    (number: number) => {
      const frame = port.current;
      if (!frame || !layout.width) return;
      activePage.current = number;
      frame.scrollTop = layout.top(number) - 8;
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
      size(Math.max(1, entry.contentRect.width - 24));
      track();
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, [track]);
  useLayoutEffect(() => {
    const frame = port.current;
    if (!layout.width || !frame) return;
    const old = previous.current;
    previous.current = layout;
    if (!old) {
      jump(start.current);
      return;
    }
    if (old.turn !== layout.turn) {
      jump(activePage.current);
      return;
    }
    const focus = anchor.current;
    if (focus) {
      anchor.current = undefined;
      frame.scrollTop =
        layout.top(focus.n) +
        focus.fraction * layout.height(focus.n) -
        focus.top;
      frame.scrollLeft = 12 + focus.horizontal * layout.width - focus.left;
      track();
      return;
    }
    // Keep the same position in the first visible page as a mixed-size
    // document reports actual dimensions, and on width or scale changes.
    const n = old.at(frame.scrollTop + 8);
    const fraction = (frame.scrollTop + 8 - old.top(n)) / old.height(n);
    frame.scrollTop = layout.top(n) + fraction * layout.height(n) - 8;
    frame.scrollLeft *= layout.width / old.width;
    track();
  }, [layout, track, jump]);
  useEffect(() => {
    const frame = port.current;
    if (!frame) return;
    const zoomAt = (next: number, x: number, y: number) => {
      if (next === zoom) return;
      const bounds = frame.getBoundingClientRect();
      const left = x - bounds.left;
      const top = y - bounds.top;
      const n = layout.at(frame.scrollTop + top);
      anchor.current = {
        n,
        top,
        left,
        fraction: (frame.scrollTop + top - layout.top(n)) / layout.height(n),
        horizontal: (frame.scrollLeft + left - 12) / layout.width,
      };
      scale(next);
    };
    const double = (event: MouseEvent) => {
      if (
        !(event.target instanceof Element && event.target.closest("a")) &&
        !window.getSelection()?.toString()
      )
        zoomAt(zoom > 1 ? 1 : 2, event.clientX, event.clientY);
    };
    let pinch:
      | { x: number; y: number; distance: number; next: number }
      | undefined;
    function touch(event: TouchEvent) {
      const [a, b] = Array.from(event.touches);
      if (!a || !b || event.touches.length !== 2) return;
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
        const stack = frame?.firstElementChild;
        if (stack instanceof HTMLElement && frame) {
          const rect = frame.getBoundingClientRect();
          stack.style.transformOrigin = `${pinch.x - rect.left + frame.scrollLeft}px ${pinch.y - rect.top + frame.scrollTop}px`;
          stack.style.transform = `scale(${pinch.next / zoom})`;
        }
      }
    }
    function finish(e?: TouchEvent) {
      if (!pinch) return;
      const stack = frame?.firstElementChild;
      if (stack instanceof HTMLElement) stack.style.transform = "";
      if (e?.type === "touchend") zoomAt(pinch.next, pinch.x, pinch.y);
      pinch = undefined;
    }
    frame.addEventListener("dblclick", double);
    frame.addEventListener("touchstart", touch, { passive: false });
    frame.addEventListener("touchmove", touch, { passive: false });
    frame.addEventListener("touchend", finish);
    frame.addEventListener("touchcancel", finish);
    return () => {
      finish();
      frame.removeEventListener("dblclick", double);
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
    if (input instanceof HTMLInputElement && input.closest(".fr-dock"))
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
      if (event.key === "Escape" && !event.isComposing) back(event);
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
        {width > 0 && (
          <div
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
          jump={jump}
          close={close}
        />
      ) : (
        <PagePill
          current={page}
          count={doc.numPages}
          zoom={zoom}
          reset={() => scale(1)}
          find={() => setDock("find")}
          go={() => setDock("go")}
        />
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
