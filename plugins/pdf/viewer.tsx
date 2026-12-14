import { pluginBridge } from "@work-system/protocol/plugins";
import { PluginViewerBody } from "@work-system/ui/screens/plugin/builtin-file-views";
import {
  getDocument,
  InvalidPDFException,
  PasswordException,
  type PDFDocumentProxy,
  type RenderTask,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import "pdfjs-dist/legacy/build/pdf.worker.min.mjs";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import { app, connect, host } from "./bridge";
import { Find, type Match } from "./find";
import { pageContent } from "./page-content";
import { readPosition, trackPosition } from "./position";
import { PdfFailure, PdfLoading } from "./read-state";
import "./style.css";

const input = z.object({
  file: z.object({
    name: z.string().optional(),
    resourceUri: z.union([
      z.string().startsWith("ws-file://"),
      z.string().startsWith("attachment://"),
    ]),
    page: z.number().int().positive().optional(),
  }),
});
type File = z.infer<typeof input>["file"];
const element = document.getElementById("root");
if (!element) throw Error("Missing PDF view");
const entry = element.dataset.entry === "preview" ? "preview" : "file";
const root = createRoot(element);
let current: File | undefined;
let read: AbortController | undefined;
let documentTask: ReturnType<typeof getDocument> | undefined;
let loaded: PDFDocumentProxy | undefined;
let tables: Record<string, Record<string, string>> | undefined;

// The iframe has no network or Worker grant. PDF.js uses its packaged in-process
// worker and reads auxiliary font and character map bytes through this factory.
class PackagedData {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    tables ??= z
      .record(z.string(), z.record(z.string(), z.string()))
      .parse(
        JSON.parse(document.getElementById("pdf-data")?.textContent ?? "{}"),
      );
    const encoded = tables[kind]?.[filename];
    if (!encoded) throw Error("Missing PDF font or character map");
    return Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
  }
}

function Page({
  doc,
  number,
  jump,
}: {
  doc: PDFDocumentProxy;
  number: number;
  jump?: (page: number) => void;
}) {
  const overlay = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const surface = overlay.current;
    let generation = 0;
    let job: RenderTask | undefined;
    let width = 0;
    let visible = false;
    let disposed = false;
    const draw = async () => {
      if (!visible || !width) return;
      const attempt = ++generation;
      job?.cancel();
      try {
        const page = await doc.getPage(number);
        if (disposed || attempt !== generation) return;
        const natural = page.getViewport({ scale: 1 });
        if (surface && jump && !surface.hasChildNodes()) {
          void pageContent(doc, page, jump)
            .then((layer) => {
              if (!disposed && attempt === generation)
                surface.replaceChildren(layer);
            })
            .catch(() => {}); // A malformed text layer must not hide a readable page.
        }
        const scale = Math.min(
          (width * Math.min(devicePixelRatio, 2)) / natural.width,
          Math.sqrt(16_000_000 / (natural.width * natural.height)),
        );
        const viewport = page.getViewport({ scale });
        canvas.style.aspectRatio = `${natural.width} / ${natural.height}`;
        canvas.width = Math.max(1, Math.ceil(viewport.width));
        canvas.height = Math.max(1, Math.ceil(viewport.height));
        job = page.render({ canvas, viewport });
        await job.promise;
      } catch {
        if (!disposed && attempt === generation) showError(undefined, "render");
      }
    };
    const size = new ResizeObserver(([box]) => {
      if (!box || width === box.contentRect.width) return;
      width = box.contentRect.width;
      void draw();
    });
    const intersection = new IntersectionObserver(
      ([box]) => {
        const next = !!box?.isIntersecting;
        if (next === visible) return;
        visible = next;
        if (visible) void draw();
        else {
          generation++;
          job?.cancel();
          surface?.replaceChildren();
          canvas.width = 1;
          canvas.height = 1;
        }
      },
      { rootMargin: "100%" },
    );
    size.observe(canvas);
    intersection.observe(canvas);
    return () => {
      disposed = true;
      generation++;
      size.disconnect();
      intersection.disconnect();
      job?.cancel();
    };
  }, [doc, number, jump]);
  const canvas = (
    <canvas
      ref={ref}
      width={1}
      height={1}
      className={jump ? "w-full h-auto" : undefined}
      style={{ aspectRatio: "612 / 792" }}
      aria-label={`Page ${number}`}
    />
  );
  return jump ? (
    <div className="relative">
      {canvas}
      <div ref={overlay} />
    </div>
  ) : (
    canvas
  );
}

function clear() {
  read?.abort();
  read = undefined;
  loaded = undefined;
  flushSync(() => root.render(null));
  if (documentTask) void documentTask.destroy().catch(() => {});
  documentTask = undefined;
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
        const scroller = page.parentElement;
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

function Reader({ doc, file }: { doc: PDFDocumentProxy; file: File }) {
  const [initial] = useState(() =>
    entry === "file" ? readPosition(doc.numPages, file.page) : undefined,
  );
  const [zoom, setZoom] = useState(initial?.zoom ?? 1);
  const tracker = useRef<ReturnType<typeof trackPosition>>(undefined);
  const currentMatch = useRef<(() => void) | undefined>(undefined);
  const jump = useCallback((number: number, match?: Match) => {
    const page =
      document.querySelectorAll<HTMLElement>("[data-pdf-page]")[number - 1];
    if (!page) return;
    currentMatch.current?.();
    const scroller = page.parentElement;
    const first = scroller?.firstElementChild;
    if (!first || !scroller) return;
    scroller.scrollTop =
      page.getBoundingClientRect().top - first.getBoundingClientRect().top;
    tracker.current?.report(number);
    const remember = () => tracker.current?.save(number);
    remember();
    if (match) currentMatch.current = revealMatch(page, match, remember);
  }, []);
  useEffect(() => {
    if (entry !== "file") return;
    const handle = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented)
        return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (["+", "=", "-", "0"].includes(event.key)) {
        event.preventDefault();
        setZoom((value) =>
          event.key === "0"
            ? 1
            : Math.min(
                5,
                Math.max(0.5, value + (event.key === "-" ? -0.25 : 0.25)),
              ),
        );
      }
    };
    document.addEventListener("keydown", handle);
    return () => {
      document.removeEventListener("keydown", handle);
      currentMatch.current?.();
    };
  }, []);
  useLayoutEffect(() => {
    if (entry !== "file") return;
    const active = trackPosition(initial, reportPage);
    tracker.current = active;
    return () => active?.dispose();
  }, [initial]);
  useLayoutEffect(() => tracker.current?.requestPage(file.page), [file.page]);
  useLayoutEffect(() => tracker.current?.scale(zoom), [zoom]);
  const pages = Array.from({ length: doc.numPages }, (_, index) => (
    <Page
      key={index + 1}
      doc={doc}
      number={index + 1}
      jump={entry === "file" ? jump : undefined}
    />
  ));
  return (
    <>
      {entry === "file" && (
        <Find
          doc={doc}
          show={(match) => jump(match.page, match)}
          reset={() => currentMatch.current?.()}
          onResize={() => tracker.current?.reframe()}
        />
      )}
      <PluginViewerBody
        entry={entry}
        resource={{
          kind: "pdf",
          sourceId: file.resourceUri,
          page: file.page,
          pages,
          onUserPageChange:
            entry === "file"
              ? (page) => tracker.current?.report(page)
              : undefined,
        }}
      />
    </>
  );
}
function showPages(doc: PDFDocumentProxy, file: File) {
  root.render(<Reader doc={doc} file={file} />);
}
const resourceError = z.object({
  data: z.object({
    code: z.string(),
    byteSize: z.number().int().nonnegative().optional(),
  }),
});

function showError(error?: unknown, stage: "read" | "render" = "read") {
  clear();
  const { code, byteSize } = resourceError.safeParse(error).data?.data ?? {};
  if (code === "too_large") {
    root.render(
      <PdfFailure kind="too-large" name={current?.name} byteSize={byteSize} />,
    );
    return;
  }
  if (
    code === "forbidden" ||
    code === "not_found" ||
    code === "unauthenticated"
  ) {
    root.render(<PdfFailure kind="no-access" />);
    return;
  }
  const message =
    error instanceof InvalidPDFException
      ? "This file is damaged or isn't a PDF."
      : error instanceof PasswordException
        ? "This PDF is password-protected."
        : stage === "render"
          ? "Couldn't display this PDF."
          : "Couldn't read this PDF.";
  root.render(
    <PdfFailure
      kind="error"
      message={message}
      attachment={
        entry === "file" && !!current?.resourceUri.startsWith("attachment://")
      }
      retry={current ? () => void load() : undefined}
    />,
  );
}
async function load() {
  clear();
  const file = current;
  if (!file) return;
  const controller = new AbortController();
  read = controller;
  root.render(<PdfLoading />);
  let stage: "read" | "render" = "read";
  try {
    const response = await app.readServerResource(
      { uri: file.resourceUri },
      { signal: controller.signal },
    );
    controller.signal.throwIfAborted();
    const item = response.contents.find(
      (item) => item.uri === file.resourceUri,
    );
    if (!item || !("blob" in item) || typeof item.blob !== "string")
      throw Error("Missing PDF bytes");
    stage = "render";
    documentTask = getDocument({
      data: Uint8Array.from(atob(item.blob), (char) => char.charCodeAt(0)),
      useWorkerFetch: false,
      useWasm: false,
      wasmUrl: "ws-pdf:decoder/",
      BinaryDataFactory: PackagedData,
    });
    const doc = await documentTask.promise;
    controller.signal.throwIfAborted();
    loaded = doc;
    if (current) showPages(doc, current);
  } catch (error) {
    if (!controller.signal.aborted) showError(error, stage);
  }
}

function selectFile(args: unknown) {
  const previous = current;
  current = input.safeParse(args).data?.file;
  if (!current) return showError();
  if (previous?.resourceUri !== current.resourceUri || !read) void load();
  else if (loaded && previous.page !== current.page) showPages(loaded, current);
}
app.onhostcontextchanged = (context) => {
  if ("work-system/context" in context)
    selectFile(context["work-system/context"]);
};
connect({
  input: selectFile,
  invalidate(uri) {
    if (current && (!uri || uri === current.resourceUri)) void load();
  },
  teardown() {
    current = undefined;
    clear();
  },
  failure: showError,
});
