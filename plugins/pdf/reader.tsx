import { pluginBridge } from "@work-system/protocol/plugins";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { host } from "./bridge";
import { controls } from "./commands";
import { tabletReader, useFileMenu } from "./file-menu";
import { Find, type Match } from "./find";
import {
  firstPage,
  layoutPages,
  rowFor,
  type Settings,
  type Size,
  stepZoom,
  visibleRows,
  wheelTurn,
} from "./layout";
import { Page } from "./page";
import {
  type Anchor,
  measure,
  readPosition,
  remember,
  restore,
} from "./position";
import { Thumbnails } from "./thumbnails";
import { Toolbar } from "./toolbar";

function useViewport() {
  const ref = useRef<HTMLElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0, frame: innerWidth });
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const resize = () => {
      if (node.clientWidth && node.clientHeight)
        setSize((old) =>
          old.width === node.clientWidth &&
          old.height === node.clientHeight &&
          old.frame === innerWidth
            ? old
            : {
                width: node.clientWidth,
                height: node.clientHeight,
                frame: innerWidth,
              },
        );
    };
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    window.addEventListener("resize", resize);
    resize();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
    };
  }, []);
  return { ref, size };
}

type DocumentProps = {
  doc: PDFDocumentProxy;
  requested?: number;
  name?: string;
  onError: () => void;
};

export function Preview({ doc, requested, onError }: DocumentProps) {
  const { ref, size } = useViewport();
  const [ratio, setRatio] = useState(1);
  const onSize = useCallback(
    (_: number, value: Size) => setRatio(value.height / value.width),
    [],
  );
  const page = Math.min(doc.numPages, requested ?? 1);
  return (
    <section
      ref={ref}
      data-slot="pdf-preview-page"
      data-page={page}
      className="min-h-0 flex-1 overflow-hidden bg-white"
    >
      <div style={{ height: Math.round(size.width * ratio) }}>
        <Page
          number={page}
          source={{ doc, rotation: 0, onSize, onError }}
          width={size.width}
        />
      </div>
    </section>
  );
}

export function Reader({ doc, requested, name, onError }: DocumentProps) {
  const total = doc.numPages;
  const [initial] = useState(() => readPosition(total, requested));
  const [settings, setSettings] = useState<Settings>({
    view: initial?.view ?? "continuous",
    zoom: initial?.zoom ?? "auto",
    rotation: initial?.rotation ?? 0,
    thumbnails: initial?.thumbnails,
  });
  const { ref, size } = useViewport();
  const [tablet] = useState(tabletReader);
  const narrow = tablet || size.frame < 800;
  const thumbnails = settings.thumbnails ?? !narrow;
  const [finding, setFinding] = useState(false);
  const [current, setCurrent] = useState(
    firstPage(Math.min(total, initial?.page ?? requested ?? 1), settings.view),
  );
  const [offset, setOffset] = useState(0);
  const anchor = useRef<Anchor>(
    initial ?? { page: current, x: 0, y: 0, atTop: true },
  );
  const [sizes, setSizes] = useState<Map<number, Size>>(() => new Map());
  const onSize = useCallback((n: number, value: Size) => {
    setSizes((old) => {
      const previous = old.get(n);
      if (previous?.width === value.width && previous.height === value.height)
        return old;
      return new Map(old).set(n, value);
    });
  }, []);
  const sizeOf = useCallback(
    (n: number) => sizes.get(n) ?? sizes.get(1) ?? { width: 612, height: 792 },
    [sizes],
  );
  const source = { doc, rotation: settings.rotation, onSize, onError };
  const single = settings.view === "single" ? current : 1;
  const layout = useMemo(
    () => layoutPages(total, sizeOf, size, settings, single),
    [total, sizeOf, size, settings, single],
  );
  const row = rowFor(layout, current, settings.view);
  const percent = Math.round((row?.scale ?? 1) * 100);
  const previous = useRef(requested);
  const reported = useRef(requested ?? current);
  const fromBelow = useRef(false);
  const scrolling = useRef({ top: 0, left: 0 });
  const [match, setMatch] = useState<Match>();
  const [jumpId, bumpJump] = useState(0);

  const report = useCallback((page: number) => {
    setCurrent(page);
    if (reported.current !== page) {
      reported.current = page;
      reportPage(page);
    }
  }, []);
  const jump = useCallback(
    (number: number, hit?: Match, bottom = false, external = false) => {
      const page = firstPage(
        Math.min(total, Math.max(1, number)),
        settings.view,
      );
      anchor.current = { page, y: 0, x: 0, atTop: true };
      fromBelow.current = bottom;
      setMatch(hit);
      if (external) reported.current = page;
      report(page);
      bumpJump((n) => n + 1);
    },
    [report, settings.view, total],
  );

  useLayoutEffect(() => {
    if (previous.current === requested) return;
    previous.current = requested;
    if (requested !== undefined && requested !== reported.current)
      jump(requested, undefined, false, true);
  }, [requested, jump]);

  function change(next: Partial<Settings>) {
    if (next.view && next.view !== settings.view) {
      const page = firstPage(current, next.view);
      anchor.current = { page, x: 0, y: 0, atTop: true };
      report(page);
    }
    setSettings((old) => ({ ...old, ...next }));
  }

  // Keep a point on the same sheet across resizing, reflow and lazy decoding.
  // A programmatic move must not turn into a second, spurious page report.
  const previousFrame = useRef<{
    size: Size;
    finding: boolean;
  }>(undefined);
  useLayoutEffect(() => {
    const target = ref.current;
    if (!target || !size.height) return;
    const old = previousFrame.current;
    const keep =
      old &&
      old.finding !== finding &&
      old.size.width === size.width &&
      settings.zoom !== "fit-page";
    if (keep)
      anchor.current = measure(
        layout,
        size,
        target.scrollTop,
        target.scrollLeft,
      );
    const position = restore(layout, size, settings, anchor.current);
    target.scrollTop = fromBelow.current ? layout.height : position.top;
    target.scrollLeft = position.left;
    if (fromBelow.current && sizes.has(current)) {
      fromBelow.current = false;
      anchor.current = measure(
        layout,
        size,
        target.scrollTop,
        target.scrollLeft,
      );
    }
    scrolling.current = { top: target.scrollTop, left: target.scrollLeft };
    setOffset(target.scrollTop);
    if (old) remember(anchor.current, settings);
    previousFrame.current = { size, finding };
  }, [layout, jumpId]);

  function scroll() {
    const target = ref.current;
    if (!target) return;
    const top = target.scrollTop;
    const left = target.scrollLeft;
    if (top === scrolling.current.top && left === scrolling.current.left)
      return;
    fromBelow.current = false;
    const point = measure(layout, size, top, left);
    if (top === scrolling.current.top) point.page = current;
    scrolling.current = { top, left };
    anchor.current = point;
    setOffset(top);
    report(point.page);
    remember(point, settings);
  }

  const tools = controls({
    settings,
    page: current,
    total,
    percent,
    thumbnails,
    finding,
    change,
    jump: (number) => {
      jump(number);
      ref.current?.focus({ preventScroll: true });
    },
    zoomBy: (direction) => change({ zoom: stepZoom(percent, direction) }),
    find: () => setFinding((old) => !old),
  });
  const menu = useFileMenu(doc, name, tools, size.frame, tablet);
  const turns = useRef(0);
  const wheel = useEffectEvent((event: WheelEvent) => {
    const target = ref.current;
    if (
      !target ||
      event.defaultPrevented ||
      event.ctrlKey ||
      settings.view !== "single"
    )
      return;
    const delta = wheelTurn(
      target.scrollTop,
      target.scrollHeight - target.clientHeight,
      event.deltaY,
    );
    if (!delta) return;
    event.preventDefault();
    const next = current + delta;
    if (Date.now() < turns.current || next < 1 || next > total) return;
    turns.current = Date.now() + 350;
    jump(next, undefined, delta < 0);
  });
  const key = useEffectEvent((event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented)
      return;
    if (!(event.metaKey || event.ctrlKey)) return;
    if (event.altKey && event.code === "Digit2")
      change({ thumbnails: !thumbnails });
    else if (event.altKey) return;
    else if (event.key === "0") change({ zoom: 1 });
    else if (event.key === "-" && !tools.out.disabled) tools.out.run();
    else if (["+", "="].includes(event.key) && !tools.into.disabled)
      tools.into.run();
    else if (event.code === "BracketRight") tools.rotate.run();
    else if (event.code === "KeyP" && menu.print)
      void menu.print().catch(() => {});
    else return;
    event.preventDefault();
  });
  useEffect(() => {
    const target = ref.current;
    const onWheel = (event: WheelEvent) => wheel(event);
    const onKey = (event: KeyboardEvent) => key(event);
    target?.addEventListener("wheel", onWheel, { passive: false });
    document.addEventListener("keydown", onKey);
    return () => {
      target?.removeEventListener("wheel", onWheel);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  const visible = size.height ? visibleRows(layout, offset, size.height) : [];
  // A small document keeps its page landmarks in the accessibility tree.
  // Canvas and text resources are still bounded by the viewport.
  const landmarks = total <= 3 ? layout.rows : visible;
  const showingMatch =
    match &&
    visible.some((row) => row.sheets.some((s) => s.page === match.page));
  useLayoutEffect(() => {
    if (!match || !showingMatch) return;
    const page = ref.current?.querySelector<HTMLElement>(
      `[data-pdf-page="${match.page}"]`,
    );
    if (page) return revealMatch(page, match, scroll);
  }, [match, showingMatch, settings.rotation, settings.view]);

  return (
    <>
      <Find
        doc={doc}
        open={finding}
        setOpen={setFinding}
        show={(hit) => jump(hit.page, hit)}
        reset={() => setMatch(undefined)}
      />
      <div
        data-slot="file-pdf"
        data-reader={tablet ? "ipad" : undefined}
        className="relative flex min-h-0 min-w-0 flex-1"
      >
        <p className="sr-only" aria-live="polite">
          {current} / {total}
        </p>
        {thumbnails && (
          <Thumbnails
            source={source}
            sizeOf={sizeOf}
            settings={settings}
            page={current}
            height={size.height}
            overlay={narrow}
            jump={(n) => {
              if (narrow) change({ thumbnails: false });
              jump(n);
              ref.current?.focus({ preventScroll: true });
            }}
          />
        )}
        <section
          ref={ref}
          aria-label="PDF pages"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard scrolling and Find return focus to this region.
          tabIndex={0}
          className="pdf-pages"
          onScroll={scroll}
        >
          <div
            className="relative"
            style={{ width: layout.width, height: layout.height }}
          >
            {landmarks.flatMap((row) =>
              row.sheets.map((sheet) => (
                <div
                  key={sheet.page}
                  data-pdf-page={sheet.page}
                  className="pdf-paper"
                  style={{
                    top: row.top,
                    left:
                      Math.floor((layout.width - row.width) / 2) + sheet.left,
                    width: sheet.width,
                    height: sheet.height,
                  }}
                >
                  {visible.includes(row) && (
                    <Page
                      source={source}
                      number={sheet.page}
                      width={sheet.width}
                      jump={jump}
                    />
                  )}
                </div>
              )),
            )}
          </div>
        </section>
        {(narrow || !menu.enabled) && (
          <Toolbar tools={tools} beside={thumbnails} fallback={!menu.enabled} />
        )}
      </div>
    </>
  );
}

function reportPage(page: number) {
  const method = "work-system/notifications/page-changed";
  void host
    .notification({ method, params: pluginBridge[method].parse({ page }) })
    .catch((error) =>
      console.warn("Couldn't send the PDF page position.", error),
    );
}
function revealMatch(page: HTMLElement, match: Match, remember: () => void) {
  const reveal = () => {
    const runs = page.querySelectorAll("svg text");
    if (!runs.length) return false;
    const range = new Range();
    let offset = 0;
    for (const run of runs) {
      const text = run.firstChild;
      if (!text) continue;
      const end = offset + (text.textContent?.length ?? 0);
      if (offset <= match.start && match.start < end)
        range.setStart(text, match.start - offset);
      if (offset < match.end && match.end <= end) {
        range.setEnd(text, match.end - offset);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        const scroller = page.closest<HTMLElement>(".pdf-pages");
        if (scroller) {
          const bounds = scroller.getBoundingClientRect();
          const hit = range.getBoundingClientRect();
          if (hit.top < bounds.top || hit.bottom > bounds.bottom)
            scroller.scrollTop += hit.top - bounds.top - bounds.height / 2;
          if (hit.left < bounds.left || hit.right > bounds.right)
            scroller.scrollLeft += hit.left - bounds.left - bounds.width / 2;
        }
        remember();
        return true;
      }
      offset = end + (run.hasAttribute("data-eol") ? 1 : 0);
    }
    return true;
  };
  if (reveal()) return;
  const observer = new MutationObserver(() => {
    if (reveal()) observer.disconnect();
  });
  observer.observe(page, { childList: true, subtree: true });
  return () => observer.disconnect();
}
