import { fromMarkdown } from "mdast-util-from-markdown";
import { readEvidenceDisclosureOpening } from "./evidence-details.ts";

export const evidenceAccordionOpening =
  /^\{%\s+accordion\s+single\s*=\s*true\s*%\}(?=[ \t]*(?:\r?\n|$))/u;
const groupClosing = /\r?\n[ \t]*(\{%[ \t]*\/accordion[ \t]*%\})[ \t\r\n]*$/u;
const itemClosing = /^\{%[ \t]*\/accordion_item[ \t]*%\}[ \t]*(?=\r?\n|$)/u;

function removeIndent(source: string, prefix: string) {
  if (!prefix) return source;
  return source
    .split("\n")
    .map((line) => (line.startsWith(prefix) ? line.slice(prefix.length) : line))
    .join("\n");
}

export function readEvidenceAccordion(raw: string) {
  const opening = evidenceAccordionOpening.exec(raw)?.[0];
  const ending = groupClosing.exec(raw);
  const closing = ending?.[1];
  if (!opening || !ending || !closing) return;
  const interior = raw.slice(opening.length, ending.index);
  const whitespace = /^\s*/u.exec(interior)?.[0] ?? "";
  const indent = whitespace.slice(whitespace.lastIndexOf("\n") + 1);
  const source = removeIndent(interior, indent);
  const nodes = fromMarkdown(source).children;
  const items: {
    opening: string;
    closing: string;
    title: string;
    open: boolean;
    body: string;
    bodyOffset?: number;
  }[] = [];
  let cursor = 0;
  let depth = 0;
  let item: ReturnType<typeof readEvidenceDisclosureOpening>;
  let bodyStart = 0;
  for (const node of nodes) {
    if (node.type !== "paragraph") continue;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) continue;
    const atLineStart = (offset: number) =>
      !offset || source[offset - 1] === "\n";
    for (const match of source
      .slice(start, end)
      .matchAll(/^\{%[ \t]+(?:accordion_item\b|\/accordion_item\b)/gmu)) {
      const at = start + match.index;
      if (
        !atLineStart(at) ||
        node.children.some(
          (child) =>
            child.type === "inlineCode" &&
            (child.position?.start.offset ?? Infinity) <= at &&
            at < (child.position?.end.offset ?? 0),
        )
      )
        continue;
      const line = source.slice(at);
      const endTag = itemClosing.exec(line);
      if (endTag) {
        if (!depth || --depth !== 0 || !item) continue;
        let body = source
          .slice(bodyStart, at)
          .replace(/\r?\n(?:[ \t]*\r?\n)*$/u, "");
        if (indent) {
          const prefix = /^[ \t]+/u.exec(body)?.[0] ?? "";
          if (
            prefix &&
            body
              .split("\n")
              .every((row) => !row.trim() || row.startsWith(prefix))
          )
            body = removeIndent(body, prefix);
        }
        items.push({
          opening: item.source,
          closing: endTag[0].trimEnd(),
          title: item.title,
          open: item.open,
          body,
          bodyOffset: indent ? undefined : opening.length + bodyStart,
        });
        cursor = at + endTag[0].length;
        item = undefined;
      } else {
        const header = readEvidenceDisclosureOpening(line);
        if (header?.kind !== "accordion_item") continue;
        if (depth++ !== 0) continue;
        if (source.slice(cursor, at).trim()) return;
        item = header;
        const gap = /^[ \t]*(?:\r?\n[ \t]*(?=\r?\n|$))*\r?\n/u.exec(
          line.slice(header.source.length),
        );
        bodyStart = at + header.source.length + (gap?.[0].length ?? 0);
      }
    }
  }
  if (depth || !items.length || source.slice(cursor).trim()) return;
  return { opening, closing, items };
}
