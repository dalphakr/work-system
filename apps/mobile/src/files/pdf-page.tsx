import { LoaderCircleIcon } from "lucide-react";
import {
  OPS,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type RenderTask,
  Util,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { Problem } from "../ui";
import { glyphPositions, type Match } from "./find";

const svgNS = "http://www.w3.org/2000/svg";
const link = z.object({
  subtype: z.literal("Link"),
  rect: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  url: z.string().optional(),
  dest: z.union([z.string(), z.array(z.unknown())]).optional(),
});

export async function content(page: PDFPageProxy) {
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
      if (run.dir === "ltr") text.dataset.font = run.fontName;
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
type Advances = Map<SVGTextElement, number[]>;

// Match complete, unambiguous horizontal runs only. A ligature split across
// runs, bidi reordering or unmodelled text spacing falls back to the SVG.
async function readAdvances(
  page: PDFPageProxy,
  layer: SVGSVGElement,
): Promise<Advances> {
  const matches = new Map<string, SVGTextElement[]>();
  for (const node of layer.querySelectorAll<SVGTextElement>(
    "text[data-font]",
  )) {
    const key = `${node.dataset.font}\n${node.textContent}`;
    const entries = matches.get(key);
    if (entries) entries.push(node);
    else matches.set(key, [node]);
  }
  const metrics: Advances = new Map();
  if (!matches.size) return metrics;
  const ops = await page.getOperatorList();
  let font = "";
  const fonts: string[] = [];
  const widths = new Map<string, number[] | null>();
  for (let i = 0; i < ops.fnArray.length; i++) {
    const command = ops.fnArray[i];
    if (command === OPS.save) fonts.push(font);
    else if (command === OPS.restore) font = fonts.pop() ?? "";
    else if (command === OPS.setFont) font = ops.argsArray[i][0];
    else if (command === OPS.showText && font) {
      const run = glyphPositions(ops.argsArray[i]?.[0]);
      if (!run) continue;
      const key = `${font}\n${run.text}`;
      if (!matches.has(key)) continue;
      const seen = widths.get(key);
      if (seen === undefined) widths.set(key, run.offsets);
      else if (seen?.some((value, index) => value !== run.offsets[index]))
        widths.set(key, null);
    }
  }
  for (const [key, offsets] of widths) {
    if (!offsets) continue;
    const units = offsets.at(-1);
    if (!units) continue;
    for (const node of matches.get(key) ?? []) {
      const width = Number(node.getAttribute("textLength"));
      const natural = (Number(node.getAttribute("font-size")) * units) / 1000;
      // PDF character and word spacing can change individual advances.
      if (width > 0 && Math.abs(width - natural) < 0.05)
        metrics.set(
          node,
          offsets.map((offset) => (width * offset) / units),
        );
    }
  }
  return metrics;
}

// Match offsets include spaces for line breaks. Keep individual glyph advances
// when possible, especially for mixed Latin and CJK runs.
function mark(
  layer: SVGSVGElement,
  hits: Match[],
  current?: Match,
  metrics?: Advances,
) {
  for (const el of layer.querySelectorAll("[data-find]")) el.remove();
  if (!hits.length) return;
  const group = document.createDocumentFragment();
  let first = 0;
  for (const text of layer.querySelectorAll<SVGTextElement>("text")) {
    const start = Number(text.dataset.start),
      end = Number(text.dataset.end);
    if (end <= start) continue;
    while (true) {
      const hit = hits[first];
      if (!hit || hit.offset + hit.length > start) break;
      first++;
    }
    if (first === hits.length) break;
    if ((hits[first]?.offset ?? end) >= end) continue;
    const box = text.getBBox();
    const glyphs = text.getNumberOfChars();
    for (let i = first; i < hits.length; i++) {
      const hit = hits[i];
      if (!hit || hit.offset >= end) break;
      const from = Math.max(0, hit.offset - start);
      const to = Math.min(end - start, hit.offset + hit.length - start);
      let left = box.x + (box.width * from) / (end - start);
      let right = box.x + (box.width * to) / (end - start);
      const advances = metrics?.get(text);
      if (advances && advances.length === end - start + 1) {
        left = advances[from] ?? left;
        right = advances[to] ?? right;
      } else if (glyphs === end - start) {
        const x = text.getStartPositionOfChar(from).x;
        const x2 = text.getEndPositionOfChar(to - 1).x;
        if (x !== x2) {
          left = Math.min(x, x2);
          right = Math.max(x, x2);
        }
      }
      const bg = document.createElementNS(svgNS, "rect");
      bg.dataset.find = "true";
      if (hit === current) bg.dataset.current = "true";
      bg.setAttribute("transform", text.getAttribute("transform") ?? "");
      bg.setAttribute("x", String(left));
      bg.setAttribute("y", String(box.y));
      bg.setAttribute("width", String(Math.max(1, right - left)));
      bg.setAttribute("height", String(box.height));
      group.append(bg);
    }
  }
  layer.prepend(group);
}

function reveal(frame: HTMLElement, hit: Element) {
  const rect = hit.getBoundingClientRect(),
    port = frame.getBoundingClientRect();
  const margin = Math.min(48, port.height / 4);
  if (rect.top < port.top + margin || rect.bottom > port.bottom - margin)
    frame.scrollTop +=
      rect.top -
      port.top -
      Math.max(Math.min(margin, 12), (port.height - rect.height) / 3);
  if (rect.left < port.left + 8 || rect.right > port.right - 8)
    frame.scrollLeft += rect.left - port.left - (port.width - rect.width) / 2;
}

const noHits: Match[] = [];
export const PdfPage = memo(function PdfPage({
  doc,
  number,
  turn,
  width,
  height,
  top,
  measure,
  open,
  hits = noHits,
  current,
}: {
  doc: PDFDocumentProxy;
  number: number;
  turn: number;
  width: number;
  height: number;
  top: number;
  measure: (page: number, ratio: number) => void;
  open: (href: string | number) => void;
  hits?: Match[];
  current?: Match;
}) {
  const target = useRef<HTMLDivElement>(null);
  const [ready, show] = useState<{
    layer: SVGSVGElement | null;
    geometry: () => Promise<Advances | undefined>;
  }>();
  const [problem, fail] = useState<unknown>();
  useEffect(() => {
    const root = target.current;
    if (!root || !width) return;
    let render: RenderTask | undefined,
      disposed = false;
    let page: PDFPageProxy | undefined;
    const canvas = document.createElement("canvas");
    fail(undefined);
    show(undefined);
    void (async () => {
      page = await doc.getPage(number);
      if (disposed) return;
      const original = page.getViewport({ scale: 1 });
      measure(number, original.height / original.width);
      const rotation = (page.rotate + turn) % 360;
      const base = page.getViewport({ scale: 1, rotation });
      const ratio = width / base.width;
      const resolution = Math.min(
        Math.max(1, devicePixelRatio),
        Math.sqrt(9000000 / (base.width * base.height * ratio * ratio)),
        8192 / (Math.max(base.width, base.height) * ratio),
      );
      const view = page.getViewport({ scale: ratio * resolution, rotation });
      canvas.width = Math.ceil(view.width);
      canvas.height = Math.ceil(view.height);
      canvas.setAttribute("aria-hidden", "true");
      render = page.render({ canvas, viewport: view });
      const [, layer] = await Promise.all([
        render.promise,
        textOverlay(doc, page, rotation, open).catch(() => null),
      ]);
      if (disposed) return;
      root.replaceChildren(canvas);
      if (layer) root.append(layer);
      const rendered = page;
      let advances: Promise<Advances | undefined> | undefined;
      show({
        layer,
        geometry() {
          advances ??= layer
            ? readAdvances(rendered, layer).catch(() => undefined)
            : Promise.resolve(undefined);
          return advances;
        },
      });
    })().catch((error) => {
      if (!disposed) fail(error);
    });
    return () => {
      disposed = true;
      render?.cancel();
      canvas.width = 0;
      canvas.height = 0;
      root.replaceChildren();
      page?.cleanup();
    };
  }, [doc, number, width, turn, measure, open]);
  useLayoutEffect(() => {
    const layer = ready?.layer;
    const frame = target.current?.closest<HTMLElement>(".m-pdf-port");
    if (!ready || !layer?.isConnected || !frame) return;
    if (!hits.length) return mark(layer, hits);
    let retired = false;
    let observer: ResizeObserver | undefined;
    // Only pages with results need the display list. Keep a single lookup for
    // this rendered page and ignore it after a rotation, close or new query.
    void ready.geometry().then((metrics) => {
      if (retired || !layer.isConnected) return;
      mark(layer, hits, current, metrics);
      const active = layer.querySelector("[data-current]");
      if (!active) return;
      observer = new ResizeObserver(() => reveal(frame, active));
      observer.observe(frame);
      reveal(frame, active);
    });
    return () => {
      retired = true;
      observer?.disconnect();
    };
  }, [ready, hits, current]);
  return (
    <section
      aria-label={`Page ${number}`}
      className="m-pdf-paper"
      style={{ top, width, height }}
      data-loading={!ready || undefined}
    >
      <div ref={target} />
      {problem ? (
        <Problem error={problem} />
      ) : (
        !ready && (
          <LoaderCircleIcon
            role="img"
            aria-label="Rendering page"
            className="spin"
            size={24}
          />
        )
      )}
    </section>
  );
});
