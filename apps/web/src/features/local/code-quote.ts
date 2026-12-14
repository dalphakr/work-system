import type { TextAnchor } from "@work-system/protocol/file-comments";
import { indexText, type Span } from "./quote-index";

type CodeRoot = ShadowRoot & { getSelection?(): Selection | null };

/** Outside a shadow tree getRangeAt can point at the host instead of its text. */
export function selectedRange(shadow: CodeRoot | null) {
  const selection = document.getSelection();
  if (shadow) {
    const composed = selection?.getComposedRanges?.({
      shadowRoots: [shadow],
    })[0];
    if (
      composed &&
      !composed.collapsed &&
      shadow.contains(composed.startContainer) &&
      shadow.contains(composed.endContainer)
    ) {
      const range = document.createRange();
      range.setStart(composed.startContainer, composed.startOffset);
      range.setEnd(composed.endContainer, composed.endOffset);
      return range;
    }
    const local = shadow.getSelection?.();
    if (local?.rangeCount && !local.isCollapsed) return local.getRangeAt(0);
  }
  return selection?.rangeCount && !selection.isCollapsed
    ? selection.getRangeAt(0)
    : null;
}

/** The code renderer uses separate gutter and content columns, with token spans inside numbered rows. */
export function codeDocument(shadow: ShadowRoot, source: string) {
  const index = indexText(source.replace(/\r(?!\n)/g, "\n"));
  const starts = [0];
  for (const newline of source.matchAll(/\r\n|[\r\n]/g))
    starts.push(newline.index + newline[0].length);

  function rowText(line: number) {
    return source
      .slice(starts[line - 1], starts[line] ?? source.length)
      .replace(/[\r\n]+$/, "");
  }
  function matches(row: Element, text: string) {
    return row.textContent === text || (!text && row.textContent === "\n");
  }
  function offsetOf(node: Node, offset: number) {
    if (!shadow.contains(node)) return;
    const element = node instanceof Element ? node : node.parentElement;
    const row = element?.closest("[data-content] > [data-line]");
    if (!row) return;
    const line = Number(row.getAttribute("data-line"));
    const start = starts[line - 1],
      text = rowText(line);
    if (start === undefined || !matches(row, text)) return;
    const prefix = document.createRange();
    prefix.selectNodeContents(row);
    prefix.setEnd(node, offset);
    return start + Math.min(prefix.toString().length, text.length);
  }
  function pointAt(offset: number) {
    const line = index.lineAt(offset);
    const start = starts[line - 1];
    const row = shadow.querySelector(`[data-content] > [data-line="${line}"]`);
    if (!row || start === undefined) return;
    const text = rowText(line);
    if (!matches(row, text)) return;
    let column = Math.min(offset - start, text.length);
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!(node instanceof Text)) continue;
      if (column <= node.length) return { node, column };
      column -= node.length;
    }
  }
  function range(span: Span) {
    const a = pointAt(span.start),
      b = pointAt(span.end);
    if (!a || !b) return null;
    const result = document.createRange();
    result.setStart(a.node, a.column);
    result.setEnd(b.node, b.column);
    return result;
  }
  function offsets(r: Range): Span | null {
    const start = offsetOf(r.startContainer, r.startOffset);
    const end = offsetOf(r.endContainer, r.endOffset);
    return start === undefined || end === undefined || start >= end
      ? null
      : { start, end };
  }
  function selection(r: Range): TextAnchor | null {
    const span = offsets(r);
    if (!span || span.end - span.start > 1000) return null;
    const { start, end } = span;
    const quote = source.slice(start, end);
    if (!quote.trim()) return null;
    return {
      quote,
      prefix: source.slice(Math.max(0, start - 64), start),
      suffix: source.slice(end, end + 64),
      line: index.lineAt(start),
    };
  }
  return { index, range, offsets, selection };
}
