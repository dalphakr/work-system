import {
  type PDFDocumentProxy,
  type PDFPageProxy,
  Util,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import { z } from "zod";
import { app } from "./bridge";

export async function textRuns(page: PDFPageProxy) {
  const { items } = await page.getTextContent();
  return items.flatMap((item) => ("str" in item && item.str ? [item] : []));
}

const destination = z.union([z.string(), z.array(z.unknown())]);
const link = z.object({
  subtype: z.literal("Link"),
  rect: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  url: z.string().optional(),
  dest: destination.optional(),
  contentsObj: z.object({ str: z.string() }).optional(),
});
const reference = z.object({ num: z.number().int(), gen: z.number().int() });

async function destinationPage(
  doc: PDFDocumentProxy,
  dest: z.infer<typeof destination>,
) {
  const parts =
    typeof dest === "string" ? await doc.getDestination(dest) : dest;
  const first: unknown = parts?.[0];
  const index =
    typeof first === "number"
      ? first
      : await doc.getPageIndex(reference.parse(first));
  if (Number.isInteger(index) && index >= 0 && index < doc.numPages)
    return index + 1;
}

const svgNS = "http://www.w3.org/2000/svg";

// The PDF canvas supplies all visible glyphs. Give native selection and hit testing
// the same page coordinates, including a rotated or offset crop box.
export async function pageContent(
  doc: PDFDocumentProxy,
  page: PDFPageProxy,
  go: (page: number) => void,
  rotation: number,
) {
  const view = page.getViewport({ scale: 1, rotation });
  const layer = document.createElementNS(svgNS, "svg");
  layer.setAttribute("viewBox", `0 0 ${view.width} ${view.height}`);
  layer.setAttribute("fill", "transparent");
  layer.setAttribute("pointer-events", "none");
  layer.classList.add("absolute", "inset-0", "size-full");
  const [runs, annotations] = await Promise.all([
    textRuns(page),
    page.getAnnotations().catch(() => []),
  ]);
  for (const run of runs) {
    const [a, b, c, d, x, y] = Util.transform(view.transform, run.transform);
    const node = document.createElementNS(svgNS, "text");
    node.setAttribute(
      "transform",
      `translate(${x} ${y}) rotate(${(Math.atan2(b, a) * 180) / Math.PI})`,
    );
    node.setAttribute("font-size", String(Math.hypot(c, d)));
    if (run.width > 0) {
      node.setAttribute("textLength", String(run.width * view.userUnit));
      node.setAttribute("lengthAdjust", "spacingAndGlyphs");
    }
    node.setAttribute("pointer-events", "all");
    node.setAttribute("xml:space", "preserve");
    node.textContent = run.str.normalize();
    if (run.hasEOL) node.setAttribute("data-eol", "");
    layer.append(node);
  }
  for (const annotation of annotations) {
    const parsed = link.safeParse(annotation);
    if (!parsed.success) continue;
    const { rect, url, dest, contentsObj } = parsed.data;
    if (!dest && (!url || !/^(https?:\/\/|mailto:)/i.test(url))) continue;
    const [x, y] = view.convertToViewportPoint(rect[0], rect[1]);
    const [right, bottom] = view.convertToViewportPoint(rect[2], rect[3]);
    const anchor = document.createElementNS(svgNS, "a");
    anchor.setAttribute("href", "#");
    anchor.setAttribute(
      "aria-label",
      contentsObj?.str || url || "Go to linked page",
    );
    const box = document.createElementNS(svgNS, "rect");
    box.setAttribute("x", String(Math.min(x, right)));
    box.setAttribute("y", String(Math.min(y, bottom)));
    box.setAttribute("width", String(Math.abs(right - x)));
    box.setAttribute("height", String(Math.abs(bottom - y)));
    box.setAttribute("pointer-events", "all");
    anchor.append(box);
    anchor.addEventListener("click", (event) => {
      event.preventDefault();
      if (dest) {
        void destinationPage(doc, dest)
          .then((number) => {
            if (number && anchor.isConnected) go(number);
          })
          .catch(() => {});
      } else if (url) void app.openLink({ url }).catch(() => {});
    });
    layer.append(anchor);
  }
  return layer;
}
