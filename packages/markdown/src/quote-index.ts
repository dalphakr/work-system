import type { TextAnchor } from "@work-system/protocol/file-comments";

export interface Span {
  start: number;
  end: number;
}
export function indexText(
  text: string,
  sourceLine?: (offset: number) => number,
) {
  const lines = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") lines.push(i + 1);
  const starts: number[] = [];
  const normalized = text.replace(/\s+|[^\s]+/gu, (part, offset: number) => {
    if (/^\s/u.test(part)) {
      starts.push(offset);
      return " ";
    }
    for (let i = 0; i < part.length; i++) starts.push(offset + i);
    return part;
  });
  starts.push(text.length);
  function lineAt(offset: number) {
    if (sourceLine) return sourceLine(offset);
    let lo = 0,
      hi = lines.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if ((lines[mid] ?? 0) <= offset) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  function find(anchor: TextAnchor): Span | null {
    const needle = anchor.quote.replace(/\s+/gu, " "),
      before = anchor.prefix.replace(/\s+/gu, " "),
      after = anchor.suffix.replace(/\s+/gu, " ");
    if (!needle.trim()) return null;
    let nearest: Span | null = null,
      contextual: Span | null = null,
      matches = 0,
      distance = Infinity;
    for (
      let offset = normalized.indexOf(needle);
      offset >= 0;
      offset = normalized.indexOf(needle, offset + 1)
    ) {
      const start = starts[offset],
        end = starts[offset + needle.length];
      if (start === undefined || end === undefined) continue;
      const span = { start, end },
        delta = Math.abs(lineAt(start) - anchor.line);
      if (delta < distance) {
        nearest = span;
        distance = delta;
      }
      if (
        normalized.slice(Math.max(0, offset - before.length), offset) ===
          before &&
        normalized.startsWith(after, offset + needle.length)
      ) {
        contextual = span;
        matches++;
      }
    }
    return matches === 1 ? contextual : nearest;
  }
  return { text, lineAt, find };
}
export type QuoteIndex = ReturnType<typeof indexText>;
export function documentText(root: HTMLElement, source: string) {
  const content =
    root.querySelector<HTMLElement>(".tiptap, .work-markdown-body, pre") ??
    root;
  const owner = content.ownerDocument;
  const walker = owner.createTreeWalker(
    content,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    {
      acceptNode(node) {
        if (
          node instanceof Element &&
          node.matches(
            "button:not([data-markdown-host-target], [data-markdown-host-chip] button),[aria-hidden=true],script,style",
          )
        )
          return NodeFilter.FILTER_REJECT;
        if (node instanceof Text)
          return node.length
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_SKIP;
        return node instanceof Element &&
          node.matches("br:not(.ProseMirror-trailingBreak)")
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_SKIP;
      },
    },
  );
  const chunks: { node: Text; start: number; end: number; line: number }[] = [];
  const sourceLines = indexLines(source);
  let text = "",
    sourceAt = 0,
    prior: Element | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text)) {
      // MarkdownView may include a literal line feed after its <br>.
      const next = node.nextSibling;
      if (!(next instanceof Text && next.data.startsWith("\n"))) text += "\n";
      continue;
    }
    const block =
      node.parentElement?.closest("p,li,h1,h2,h3,h4,h5,h6,pre,tr,blockquote") ??
      content;
    if (prior && block !== prior && !text.endsWith("\n")) text += "\n";
    prior = block;
    const found = source.indexOf(node.data, sourceAt);
    const line = sourceLines(found < 0 ? sourceAt : found);
    if (found >= 0) sourceAt = found + node.length;
    chunks.push({
      node,
      start: text.length,
      end: text.length + node.length,
      line,
    });
    text += node.data;
  }
  const part = (pos: number) =>
    chunks.find((c) => c.start <= pos && pos < c.end);
  const index = indexText(text, (offset) => {
    const c = part(offset);
    return c
      ? c.line + c.node.data.slice(0, offset - c.start).split("\n").length - 1
      : 1;
  });
  function range(span: Span) {
    const first = part(span.start),
      last = part(span.end - 1);
    if (!first || !last) return null;
    const r = owner.createRange();
    r.setStart(first.node, span.start - first.start);
    r.setEnd(last.node, span.end - last.start);
    return r;
  }
  function selection(r: Range): TextAnchor | null {
    const first = chunks.find((c) => c.node === r.startContainer),
      last = chunks.find((c) => c.node === r.endContainer);
    if (!first || !last || r.collapsed) return null;
    const start = first.start + r.startOffset,
      end = last.start + r.endOffset,
      quote = text.slice(start, end);
    if (!quote.trim() || quote.length > 1000) return null;
    return {
      quote,
      prefix: text.slice(Math.max(0, start - 64), start),
      suffix: text.slice(end, end + 64),
      line: index.lineAt(start),
    };
  }
  function elementAtLine(line: number) {
    const chunk =
      chunks.find((c) => c.line + c.node.data.split("\n").length - 1 >= line) ??
      chunks.at(-1);
    return chunk?.node.parentElement;
  }
  return { index, range, selection, elementAtLine };
}
function indexLines(text: string) {
  const lines = [0];
  for (let p = text.indexOf("\n"); p !== -1; p = text.indexOf("\n", p + 1))
    lines.push(p + 1);
  return (pos: number) => {
    let lo = 0,
      hi = lines.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((lines[mid] ?? 0) <= pos) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
}
