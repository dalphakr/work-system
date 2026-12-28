import { fitFileLines, writeFileLabel } from "./composer-file-lines";
import { type Caret, tokens } from "./composer-text";

function raw(node: Node) {
  return node instanceof HTMLElement ? node.dataset.source : undefined;
}
function decoration(node: Node, side: "prefix" | "suffix") {
  return node instanceof HTMLElement ? (node.dataset[side] ?? "") : "";
}

export function editorMark(root: HTMLElement | null) {
  const node = root?.ownerDocument.getSelection()?.anchorNode;
  if (!root || !node || !root.contains(node)) return "";
  const owner = node instanceof HTMLElement ? node : node.parentElement;
  return owner?.closest<HTMLElement>("[data-prefix]")?.dataset.prefix ?? "";
}

// Keep the browser's composing text node alive throughout marked-text updates.
// React owns the editing host, never its children.
export function readEditor(root: HTMLElement) {
  const selection = root.ownerDocument.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  let body = "";
  let start: number | undefined, end: number | undefined;
  function visit(node: Node) {
    const source = raw(node);
    if (source !== undefined) {
      body += source;
      return;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      if (range?.startContainer === node)
        start = body.length + range.startOffset;
      if (range?.endContainer === node) end = body.length + range.endOffset;
      body += node.textContent;
      return;
    }
    if (node instanceof HTMLBRElement) {
      if (
        node.dataset.tail === undefined &&
        (node.nextSibling || node.dataset.break !== undefined)
      )
        body += "\n";
      return;
    }
    if (node !== root && node.previousSibling && node instanceof HTMLDivElement)
      body += "\n";
    body += decoration(node, "prefix");
    for (let i = 0; i <= node.childNodes.length; i++) {
      if (range?.startContainer === node && range.startOffset === i)
        start = body.length;
      if (range?.endContainer === node && range.endOffset === i)
        end = body.length;
      const child = node.childNodes[i];
      if (child) visit(child);
    }
    body += decoration(node, "suffix");
  }
  visit(root);
  return {
    body,
    caret:
      start !== undefined && end !== undefined ? { start, end } : undefined,
  };
}

export function selectEditor(root: HTMLElement, caret: Caret) {
  const selection = root.ownerDocument.getSelection();
  if (!selection || document.activeElement !== root) return;
  const range = document.createRange();
  function position(offset: number): [Node, number] {
    let left = offset;
    function seek(node: Node): [Node, number] | undefined {
      if (node.nodeType === Node.TEXT_NODE) {
        const size = node.textContent?.length ?? 0;
        if (left <= size) return [node, Math.max(left, 0)];
        left -= size;
        return;
      }
      left -= decoration(node, "prefix").length;
      for (const [i, child] of node.childNodes.entries()) {
        const source = raw(child);
        if (source !== undefined || child instanceof HTMLBRElement) {
          const size = source?.length ?? 1;
          if (left < size) return [node, i];
          left -= size;
        } else {
          const found = seek(child);
          if (found) return found;
        }
      }
      left -= decoration(node, "suffix").length;
    }
    return seek(root) ?? [root, root.childNodes.length];
  }
  range.setStart(...position(caret.start));
  range.setEnd(...position(caret.end));
  selection.removeAllRanges();
  selection.addRange(range);
  const rect = range.getBoundingClientRect();
  const box = root.getBoundingClientRect();
  if (rect.height) {
    if (rect.bottom > box.bottom) root.scrollTop += rect.bottom - box.bottom;
    else if (rect.top < box.top) root.scrollTop -= box.top - rect.top;
  } else if (caret.end === readEditor(root).body.length)
    root.scrollTop = root.scrollHeight;
}

function textNodes(target: Node, value: string) {
  // Both engines can snap a caret after a trailing text newline back to
  // the previous line. Explicit breaks and a final empty line keep the
  // insertion point on the intended side of the newline.
  for (const [i, line] of value.split("\n").entries()) {
    if (i) {
      const br = document.createElement("br");
      br.dataset.break = "";
      target.appendChild(br);
    }
    if (line) target.appendChild(document.createTextNode(line));
  }
}

export function paintEditor(
  root: HTMLElement,
  body: string,
  origin: string,
  caret?: Caret,
) {
  const fragment = document.createDocumentFragment();
  let offset = 0;
  const chips = tokens(body, origin);
  function append(target: Node, from: number, to: number, format: boolean) {
    let start = from;
    const startIndex = offset;
    if (format) {
      const marks = /(\*\*|~~|_|\x60)([^\n]*?)\1/gu;
      marks.lastIndex = from;
      let hit = marks.exec(body);
      while (hit && hit.index < to) {
        const end = hit.index + hit[0].length;
        const marker = hit[1] ?? "";
        const index = hit.index;
        const chip = chips.find(
          (t) =>
            t.start < end &&
            t.end > index &&
            (t.start <= index || t.end >= end),
        );
        if (
          !chip &&
          end <= to &&
          (marker !== "_" ||
            (!/\w/.test(body[hit.index - 1] ?? "") &&
              !/\w/.test(body[end] ?? "")))
        ) {
          append(target, start, hit.index, false);
          const style = document.createElement(
            marker === "**"
              ? "strong"
              : marker === "~~"
                ? "s"
                : marker === "_"
                  ? "em"
                  : "code",
          );
          style.dataset.prefix = marker;
          style.dataset.suffix = marker;
          append(style, hit.index + marker.length, end - marker.length, false);
          target.appendChild(style);
          start = end;
        }
        hit = marks.exec(body);
      }
      append(target, start, to, false);
      return;
    }
    for (let i = startIndex; i < chips.length; i++) {
      const token = chips[i];
      if (!token || token.start >= to) break;
      if (token.start < start || token.end > to) continue;
      textNodes(target, body.slice(start, token.start));
      const chip = document.createElement("span");
      chip.className = "m-compose-token";
      chip.contentEditable = "false";
      chip.dataset.kind = token.kind;
      chip.dataset.source = body.slice(token.start, token.end);
      if (
        (token.kind === "file" || token.kind === "attachment") &&
        root.classList.contains("m-writing")
      )
        writeFileLabel(chip, token.label);
      else chip.textContent = token.label;
      target.appendChild(chip);
      start = token.end;
      offset = i + 1;
    }
    textNodes(target, body.slice(start, to));
  }
  append(fragment, 0, body.length, true);
  if (body.endsWith("\n")) {
    const tail = document.createElement("br");
    tail.dataset.tail = "";
    fragment.appendChild(tail);
  }
  root.replaceChildren(fragment);
  if (chips.length) fitFileLines(root);
  if (caret) selectEditor(root, caret);
}
