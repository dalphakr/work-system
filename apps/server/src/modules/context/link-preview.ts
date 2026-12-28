import type { LinkRange, Projection } from "./conversation-content.ts";
import { firstLine } from "./first-line.ts";

const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// A plain preview discards the URL, so its dependencies must come from the
// same Markdown spans as the preview. A second first-line scan uses one
// non-input character per label. No probe character reaches the response.
export function linkPreview(
  view: Projection,
  attachment: Parameters<typeof firstLine>[1],
) {
  const preview = firstLine(view.text, attachment);
  const links: LinkRange[] = [];
  if (!view.links.length || !preview) return { preview, links };
  const marks = new Map<string, LinkRange>();
  let marked = "",
    last = 0,
    code = 0xf0000;
  const used = new Set(view.text);
  for (const link of view.links) {
    marked += view.text.slice(last, link.start);
    if (link.label && !link.definition) {
      while (used.has(String.fromCodePoint(code))) code++;
      const mark = String.fromCodePoint(code++);
      marks.set(mark, link);
      marked += `[${mark}]()`;
    }
    last = link.end;
  }
  marked += view.text.slice(last);
  const line = firstLine(marked, attachment, 81);
  const length = [...characters.segment(preview)].length;
  const limit =
    length === 80 &&
    preview.endsWith("…") &&
    firstLine(view.text, attachment, 81) !== preview
      ? 79
      : length;
  let position = 0;
  for (const { segment } of characters.segment(line)) {
    if (position >= limit) break;
    const link = marks.get(segment);
    if (!link) {
      position++;
      continue;
    }
    const label = firstLine(`[${link.label}]()`, attachment);
    if (!label) continue;
    links.push(link);
    position += [...characters.segment(label)].length;
  }
  return { preview, links };
}
