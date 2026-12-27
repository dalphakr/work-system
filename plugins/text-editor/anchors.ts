import type { pluginCommentAnchor } from "@work-system/protocol/plugins";
import { z } from "zod";
import { indexText } from "../../packages/markdown/src/quote-index.ts";
import manifest from "./plugin.json" with { type: "json" };

export type Anchor = z.output<typeof pluginCommentAnchor>;
export type Lines = { start: number; end: number };
const location = z.object({
  quote: z.string().min(1).max(640),
  line: z.int().positive(),
  prefix: z.string().max(64),
  suffix: z.string().max(64),
});

// Monaco selections live in its model rather than the browser selection.
// The host accepts a plugin position for this case, including a lone caret.
export function lineSelection(
  text: string,
  from: number,
  to: number,
  line: number,
) {
  if (from === to) {
    from = from === 0 ? 0 : text.lastIndexOf("\n", from - 1) + 1;
    const newline = text.indexOf("\n", to);
    to = newline < 0 ? text.length : newline;
  }
  const selected = text.slice(from, to);
  const quote = selected.trim();
  // The shared quote index collapses whitespace including CRLF. Exclude
  // indentation from the search key so the previous line isn't highlighted.
  const offset = selected.length - selected.trimStart().length;
  line += selected.slice(0, offset).split("\n").length - 1;
  from += offset;
  if (!quote || quote.length > 640) return null;
  const end = line + quote.split("\n").length - 1;
  const label = end === line ? `Line ${line}` : `Lines ${line}–${end}`;
  const data = {
    quote,
    line,
    prefix: text.slice(Math.max(0, from - 64), from),
    suffix: text.slice(from + quote.length, from + quote.length + 64),
  };
  if (new TextEncoder().encode(JSON.stringify(data)).length > 4096) return null;
  return { anchor: { plugin: manifest.name, label, data }, quote };
}
export function lineIndex(text: string) {
  const index = indexText(text);
  return (anchor: Anchor): Lines | null => {
    const data =
      "text" in anchor
        ? anchor.text
        : anchor.plugin === manifest.name
          ? location.safeParse(anchor.data).data
          : undefined;
    if (!data) return null;
    const span = index.find(data);
    return span
      ? { start: index.lineAt(span.start), end: index.lineAt(span.end - 1) }
      : null;
  };
}
