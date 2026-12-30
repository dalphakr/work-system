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

function conversationTarget(target: string) {
  try {
    // Match the single deep-link wrapper accepted by conversation-link-spans.
    if (/^worksystem:/i.test(target))
      target = new URL(target).searchParams.get("url")?.trim() ?? "";
    if (/^(?:thread|channel|dm):\/\//i.test(target)) return true;
    if (!/^(?:https?:\/\/|\/|#\/)/i.test(target)) return false;
    const url = new URL(target, "https://relative.invalid");
    return (
      /^#\/(?:thread|channel|dm)\//i.test(url.hash) ||
      /^\/(?:threads?|channels?|dms?)\//i.test(url.pathname)
    );
  } catch {
    return false;
  }
}

export function documentText(root: HTMLElement, source: string) {
  const content =
    root.querySelector<HTMLElement>(".tiptap, .work-markdown-body, pre") ??
    root;
  const owner = content.ownerDocument;
  // A host resolves conversation titles for the current viewer only. Index
  // each chip as one unit before slicing either the quote or its context.
  const references = new Set<Node>();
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
        if (node.parentNode && references.has(node.parentNode))
          return NodeFilter.FILTER_REJECT;
        const target =
          node instanceof Element &&
          node.localName === "button" &&
          node.getAttribute("data-markdown-host-target");
        if (target && conversationTarget(target)) {
          references.add(node);
          return NodeFilter.FILTER_ACCEPT;
        }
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
  const chunks: {
    node: Text | Element;
    value: string;
    start: number;
    end: number;
    line: number;
  }[] = [];
  const sourceLines = indexLines(source);
  let text = "",
    sourceAt = 0,
    prior: Element | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text || node instanceof Element)) continue;
    if (node instanceof Element && !references.has(node)) {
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
    const value = node instanceof Text ? node.data : "…";
    const found = node instanceof Text ? source.indexOf(value, sourceAt) : -1;
    const line = sourceLines(found < 0 ? sourceAt : found);
    if (found >= 0) sourceAt = found + value.length;
    chunks.push({
      node,
      value,
      start: text.length,
      end: text.length + value.length,
      line,
    });
    text += value;
  }
  const part = (pos: number) =>
    chunks.find((c) => c.start <= pos && pos < c.end);
  const index = indexText(text, (offset) => {
    const c = part(offset);
    return c
      ? c.line + c.value.slice(0, offset - c.start).split("\n").length - 1
      : 1;
  });
  function range(span: Span) {
    const first = part(span.start),
      last = part(span.end - 1);
    if (!first || !last) return null;
    const r = owner.createRange();
    r.setStart(first.node, span.start - first.start);
    r.setEnd(
      last.node,
      last.node instanceof Text
        ? span.end - last.start
        : last.node.childNodes.length,
    );
    return r;
  }
  function position(container: Node, offset: number, end: boolean) {
    const chunk = chunks.find(
      (c) =>
        c.node === container ||
        (c.node instanceof Element && c.node.contains(container)),
    );
    if (!chunk) {
      // A selection can also end immediately before or after an inline chip.
      const adjacent = container.childNodes[offset - (end ? 1 : 0)];
      if (!adjacent || !content.contains(container)) return;
      if (!end) return chunks.find((c) => adjacent.contains(c.node))?.start;
      for (let i = chunks.length - 1; i >= 0; i--) {
        const last = chunks[i];
        if (last && adjacent.contains(last.node)) return last.end;
      }
      return;
    }
    if (chunk.node instanceof Text) return chunk.start + offset;
    const inside = owner.createRange();
    inside.selectNodeContents(chunk.node);
    if (end) inside.setEnd(container, offset);
    else inside.setStart(container, offset);
    // A partial selection includes the whole chip unless it only touches its edge.
    const includesLabel = inside.toString().length > 0;
    return end === includesLabel ? chunk.end : chunk.start;
  }
  function selection(r: Range): TextAnchor | null {
    if (r.collapsed) return null;
    const start = position(r.startContainer, r.startOffset, false),
      end = position(r.endContainer, r.endOffset, true);
    if (start === undefined || end === undefined) return null;
    const quote = text.slice(start, end);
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
      chunks.find((c) => c.line + c.value.split("\n").length - 1 >= line) ??
      chunks.at(-1);
    return chunk?.node instanceof Element
      ? chunk.node
      : chunk?.node.parentElement;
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
