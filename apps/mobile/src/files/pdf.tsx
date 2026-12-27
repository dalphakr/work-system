import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  MinusIcon,
  PlusIcon,
  RotateCwIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import {
  getDocument,
  PasswordResponses,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type RenderTask,
  Util,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import "pdfjs-dist/legacy/build/pdf.worker.min.mjs";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";

import { useOpenLink } from "../reader-navigation";

import { IconButton, Loading, Problem } from "../ui";
import { useApp, useScreenState } from "../workspace";
import { type Match, pageMatches, pdfSearchTerm } from "./find";
import "./pdf.css";

type Challenge = { resume: (password: string) => void; wrong: boolean };

const svgNS = "http://www.w3.org/2000/svg";
const link = z.object({
  subtype: z.literal("Link"),
  rect: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  url: z.string().optional(),
  dest: z.union([z.string(), z.array(z.unknown())]).optional(),
});

async function content(page: PDFPageProxy) {
  const data = await page.getTextContent();
  return data.items.flatMap((it) => ("str" in it ? [it] : []));
}

/** Keep the canvas as the glyph source and align selection, links and highlights to its rotated viewport. */
async function textOverlay(
  doc: PDFDocumentProxy,
  page: PDFPageProxy,
  rotation: number,
  open: (href: string | number) => void,
) {
  const layer = document.createElementNS(svgNS, "svg");
  const viewport = page.getViewport({ scale: 1, rotation });
  layer.setAttribute(
    "viewBox",
    [0, 0, viewport.width, viewport.height].join(" "),
  );
  layer.classList.add("m-pdf-text");
  const [runs, links] = await Promise.all([
    content(page),
    page.getAnnotations().catch(() => []),
  ]);
  let offset = 0;
  for (const run of runs) {
    const [a, b, c, d, x, y] = Util.transform(
      viewport.transform,
      run.transform,
    );
    const text = document.createElementNS(svgNS, "text");
    text.setAttribute(
      "transform",
      "translate(" +
        x +
        " " +
        y +
        ") rotate(" +
        (Math.atan2(b, a) * 180) / Math.PI +
        ")",
    );
    text.setAttribute("font-size", String(Math.hypot(c, d)));
    if (run.width > 0) {
      text.setAttribute("textLength", String(run.width * viewport.userUnit));
      text.setAttribute("lengthAdjust", "spacingAndGlyphs");
    }
    text.dataset.start = String(offset);
    const str = run.str.normalize();
    offset += str.length;
    text.textContent = str;
    text.dataset.end = String(offset);
    if (run.hasEOL) offset++;
    layer.append(text);
  }
  for (const raw of links) {
    const item = link.safeParse(raw).data;
    if (!item) continue;
    const { url, dest, rect } = item;
    if (!dest && (!url || !/^https?:\/\//i.test(url))) continue;
    const [x, y] = viewport.convertToViewportPoint(rect[0], rect[1]);
    const [r, b] = viewport.convertToViewportPoint(rect[2], rect[3]);
    const anchor = document.createElementNS(svgNS, "a");
    const box = document.createElementNS(svgNS, "rect");
    anchor.setAttribute("href", "#");
    anchor.setAttribute("aria-label", url ?? "Go to destination");
    box.setAttribute("x", String(Math.min(x, r)));
    box.setAttribute("y", String(Math.min(y, b)));
    box.setAttribute("height", String(Math.abs(b - y)));
    box.setAttribute("width", String(Math.abs(r - x)));
    anchor.append(box);
    anchor.addEventListener("click", (event) => {
      event.preventDefault();
      if (!dest) {
        if (url) open(url);
        return;
      }
      void (async () => {
        const target =
          typeof dest === "string" ? await doc.getDestination(dest) : dest;
        const ref = target?.[0];
        const number =
          typeof ref === "number"
            ? ref
            : await doc.getPageIndex(
                z.object({ num: z.number(), gen: z.number() }).parse(ref),
              );
        if (layer.isConnected && number >= 0 && number < doc.numPages)
          open(number + 1);
      })().catch(() => {});
    });
    layer.append(anchor);
  }
  return layer;
}
function mark(layer: Element, current?: Match) {
  for (const el of layer.querySelectorAll("[data-find]")) el.remove();
  if (!current) return;
  for (const text of layer.querySelectorAll<SVGTextElement>("text")) {
    const start = Number(text.dataset.start),
      end = Number(text.dataset.end);
    if (
      start >= current.offset + current.length ||
      end <= current.offset ||
      !text.textContent
    )
      continue;
    const width = Math.max(1, text.textContent.length),
      box = text.getBBox();
    const from = Math.max(0, current.offset - start) / width,
      to = Math.min(width, current.offset + current.length - start) / width;
    const bg = document.createElementNS(svgNS, "rect");
    bg.dataset.find = "true";
    bg.setAttribute("transform", text.getAttribute("transform") ?? "");
    bg.setAttribute("x", String(box.x + from * box.width));
    bg.setAttribute("y", String(box.y));
    bg.setAttribute("width", String(Math.max(1, (to - from) * box.width)));
    bg.setAttribute("height", String(box.height));
    layer.prepend(bg);
  }
}

function Reader({ doc, initial }: { doc: PDFDocumentProxy; initial: number }) {
  const ui = useApp();
  const [requested, select] = useScreenState(
    "pdf.page",
    Math.min(Math.max(1, initial), doc.numPages),
  );
  const number = Math.min(requested, doc.numPages);
  const [turn, rotate] = useScreenState("pdf.rotate", 0);
  const [zoom, scale] = useScreenState("pdf.zoom", 1);
  const [finding, find] = useState(false);
  const [term, type] = useState(""),
    [composing, ime] = useState(false);
  const filter = pdfSearchTerm(term);
  const [result, found] = useState<{
    filter: string;
    matches: Match[];
    error?: unknown;
  }>();
  const [index, setIndex] = useState(0);
  const scanning = Boolean(filter && result?.filter !== filter);
  const matches = filter && result?.filter === filter ? result.matches : [];
  const current = matches[index];
  const port = useRef<HTMLDivElement>(null);
  const target = useRef<HTMLDivElement>(null);
  const [width, size] = useState(0);
  const [problem, fail] = useState<unknown>();
  const [ready, show] = useState<{
    layer: SVGSVGElement | null;
    page: number;
  }>();
  const openLink = useOpenLink();
  const open = useRef<(href: string | number) => void>(() => {});
  open.current = (href) => {
    if (typeof href === "number") {
      select(href);
      return;
    }
    openLink(href);
  };
  useLayoutEffect(() => {
    const root = port.current;
    if (!root) return;
    const observer = new ResizeObserver(() => size(root.clientWidth));
    observer.observe(root);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    // Android can keep even a complete word marked until the next space.
    // Debounce the live value without committing it or replacing the field.
    found(undefined);
    setIndex(0);
    if (!filter) return;
    let disposed = false;
    const scan = async () => {
      const list: Match[] = [];
      for (let page = 1; page <= doc.numPages; page++) {
        const pdfPage = await doc.getPage(page);
        if (disposed) return;
        const runs = await content(pdfPage);
        if (disposed) return;
        const text = runs
          .map((t) => t.str.normalize() + (t.hasEOL ? " " : ""))
          .join("");
        for (const hit of pageMatches(text, filter, page)) list.push(hit);
        if (page % 12 === 0)
          await new Promise((resolve) => setTimeout(resolve, 0));
        if (disposed) return;
      }
      found({ filter, matches: list });
      if (list[0]) select(list[0].page);
    };
    const timer = setTimeout(() => {
      void scan().catch((error) => {
        if (!disposed) found({ filter, matches: [], error });
      });
    }, 230);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [doc, filter, select]);
  useEffect(() => {
    const root = target.current,
      frame = port.current;
    if (!root || !frame || !width) return;
    let render: RenderTask | undefined,
      disposed = false;
    fail(undefined);
    show(undefined);
    const canvas = document.createElement("canvas");
    void (async () => {
      const page = await doc.getPage(number);
      if (disposed) return;
      const rotation = (page.rotate + turn) % 360;
      const base = page.getViewport({ scale: 1, rotation });
      const ratio = (Math.max(1, width - 24) * zoom) / base.width;
      const resolution = Math.min(
        Math.max(1, devicePixelRatio),
        Math.sqrt(9000000 / (base.width * base.height * ratio * ratio)),
        8192 / (Math.max(base.width, base.height) * ratio),
      );
      const view = page.getViewport({ scale: ratio * resolution, rotation });
      canvas.width = Math.ceil(view.width);
      canvas.height = Math.ceil(view.height);
      root.style.width = `${base.width * ratio}px`;
      root.style.height = `${base.height * ratio}px`;
      frame.scrollTop = 0;
      frame.scrollLeft = 0;
      root.replaceChildren(canvas);
      render = page.render({ canvas, viewport: view });
      const [, layer] = await Promise.all([
        render.promise,
        textOverlay(doc, page, rotation, (href) => open.current(href)).catch(
          () => null,
        ),
      ]);
      if (disposed) return;
      if (layer) root.append(layer);
      show({ layer, page: number });
    })().catch((e) => {
      if (!disposed) fail(e);
    });
    return () => {
      disposed = true;
      render?.cancel();
      canvas.width = 0;
      canvas.height = 0;
      root.replaceChildren();
    };
  }, [doc, number, turn, width, zoom]);
  // React may batch both transitions of a boolean "ready" into one render.
  // A replacement SVG needs marking even when the match has not changed.
  useLayoutEffect(() => {
    const layer = ready?.layer;
    if (!layer?.isConnected || ready?.page !== number) return;
    mark(layer, current?.page === number ? current : undefined);
    layer
      .querySelector("[data-find]")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [ready, current, number]);
  const move = (offset: number) => {
    if (!matches.length) return;
    const next = (index + offset + matches.length) % matches.length;
    const m = matches[next];
    if (m) {
      select(m.page);
      setIndex(next);
    }
  };
  const input = useRef<HTMLInputElement>(null);
  const touch = useRef<{ x: number; y: number } | undefined>(undefined);
  return (
    <>
      {finding && (
        <div className="m-pdf-find">
          <input
            ref={input}
            type="search"
            aria-label="Find in PDF"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={
              !!filter &&
              !scanning &&
              !matches.length &&
              !composing &&
              !result?.error
            }
            onInput={(e) => type(e.currentTarget.value)}
            onCompositionStart={() => ime(true)}
            onCompositionEnd={(e) => {
              type(e.currentTarget.value);
              ime(false);
            }}
            onKeyDown={(e) => {
              if (
                !composing &&
                !e.nativeEvent.isComposing &&
                e.nativeEvent.keyCode !== 229 &&
                e.key === "Enter"
              )
                move(e.shiftKey ? -1 : 1);
            }}
          />
          <small aria-live="polite">
            {!filter
              ? ""
              : scanning || (composing && !matches.length)
                ? "…"
                : result?.error
                  ? ""
                  : matches.length
                    ? `${index + 1}/${matches.length}`
                    : "No results"}
          </small>
          <IconButton
            icon={ArrowUpIcon}
            label="Previous result"
            onMouseDown={(event) => event.preventDefault()}
            disabled={!matches.length}
            onClick={() => move(-1)}
          />
          <IconButton
            icon={ArrowDownIcon}
            label="Next result"
            onMouseDown={(event) => event.preventDefault()}
            disabled={!matches.length}
            onClick={() => move(1)}
          />
          <IconButton
            icon={XIcon}
            label="Close find"
            onClick={() => {
              type("");
              ime(false);
              find(false);
            }}
          />
        </div>
      )}
      <div
        className="m-pdf-port"
        ref={port}
        onTouchStart={(e) => {
          const t = e.touches[0];
          touch.current =
            t && e.touches.length === 1 && t.clientX > 32
              ? { x: t.clientX, y: t.clientY }
              : undefined;
        }}
        onTouchEnd={(e) => {
          const start = touch.current,
            t = e.changedTouches[0];
          touch.current = undefined;
          if (
            !start ||
            !t ||
            zoom !== 1 ||
            Math.abs(t.clientY - start.y) > 40 ||
            Math.abs(t.clientX - start.x) < 70
          )
            return;
          select(
            Math.max(
              1,
              Math.min(doc.numPages, number + (t.clientX > start.x ? -1 : 1)),
            ),
          );
        }}
      >
        <div className="m-pdf-paper" ref={target} />
        {!ready && !problem && <Loading label="Rendering page…" />}
        <Problem
          error={
            problem ?? (filter === result?.filter ? result?.error : undefined)
          }
        />
      </div>
      <nav className="m-pdf-controls" aria-label="PDF controls">
        <IconButton
          label="Previous page"
          icon={ChevronLeftIcon}
          disabled={number <= 1}
          onClick={() => select(number - 1)}
        />
        <button
          type="button"
          onClick={() =>
            ui.show(
              "Go to page",
              <Go current={number} max={doc.numPages} select={select} />,
            )
          }
        >
          {number} / {doc.numPages}
        </button>
        <IconButton
          label="Next page"
          icon={ChevronRightIcon}
          disabled={number >= doc.numPages}
          onClick={() => select(number + 1)}
        />
        <IconButton
          label="Zoom out"
          icon={MinusIcon}
          onClick={() => scale(zoom - 0.5)}
          disabled={zoom <= 1}
        />
        <IconButton
          label="Zoom in"
          icon={PlusIcon}
          onClick={() => scale(zoom + 0.5)}
          disabled={zoom >= 4}
        />
        <IconButton
          label="Rotate"
          icon={RotateCwIcon}
          onClick={() => rotate((turn + 90) % 360)}
        />
        <IconButton
          label="Find"
          icon={SearchIcon}
          onClick={() => {
            find(true);
            requestAnimationFrame(() => input.current?.focus());
          }}
        />
      </nav>
    </>
  );
}
function Go({
  current,
  max,
  select,
}: {
  current: number;
  max: number;
  select: (page: number) => void;
}) {
  const ui = useApp();
  const [target, set] = useState(String(current));
  return (
    <form
      className="m-form"
      onSubmit={(event) => {
        event.preventDefault();
        const page = Number(target);
        if (!Number.isInteger(page) || page < 1 || page > max) return;
        select(page);
        ui.close();
      }}
    >
      <label>
        Page
        <input
          required
          min={1}
          max={max}
          type="number"
          value={target}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <button type="submit" className="m-primary">
        Go to page
      </button>
    </form>
  );
}
export default function Pdf({
  bytes,
  page,
}: {
  bytes: Uint8Array<ArrayBuffer>;
  page?: number;
}) {
  const [doc, load] = useState<PDFDocumentProxy>();
  const [problem, fail] = useState<unknown>();
  const [challenge, request] = useState<Challenge>();
  const [password, set] = useState("");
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
  if (problem) return <Problem error={problem} />;
  if (challenge)
    return (
      <form
        className="m-form"
        onSubmit={(e) => {
          e.preventDefault();
          challenge.resume(password);
          set("");
          request(undefined);
        }}
      >
        <label>
          Password
          <input
            required
            type="password"
            value={password}
            autoComplete="off"
            onChange={(e) => set(e.target.value)}
          />
        </label>
        {challenge.wrong && <p role="alert">Incorrect password.</p>}
        <button type="submit" className="m-primary">
          Open PDF
        </button>
      </form>
    );
  return doc ? (
    <Reader doc={doc} initial={page ?? 1} />
  ) : (
    <Loading label="Opening PDF…" />
  );
}
