import { paintEditor } from "./composer-editor";
import {
  type SummaryDraft,
  summaryDraft,
  summaryLinks,
  summaryMarkdown,
} from "./context-summary";

// A chip owns its original destination even when its neighbours have the
// same label. Keep addresses out of the editing host and the clipboard.
export function summaryField(origin: string) {
  const links = new WeakMap<Node, { label: string; source: string }>();

  function render(draft: SummaryDraft) {
    const host = document.createElement("div");
    const { markdown } = summaryLinks(summaryMarkdown(draft));
    paintEditor(host, markdown, origin);
    const chips = host.querySelectorAll<HTMLElement>(".m-compose-token");
    for (const [index, chip] of chips.entries()) {
      const ref = draft.references[index];
      const source = chip.dataset.source;
      delete chip.dataset.source;
      if (!ref || !source) continue;
      const label = draft.text.slice(ref.start, ref.end);
      if (
        chip.textContent === label &&
        summaryLinks(ref.source).markdown === source
      )
        links.set(chip, { label, source: ref.source });
    }
    return host;
  }

  function read(field: HTMLElement): SummaryDraft {
    const references: SummaryDraft["references"] = [];
    let text = "";
    function visit(node: Node) {
      const ref = links.get(node);
      if (ref && ref.label === node.textContent) {
        const start = text.length;
        text += ref.label;
        references.push({ start, end: text.length, source: ref.source });
      } else if (node.nodeType === Node.TEXT_NODE) {
        text += node.textContent;
      } else if (node instanceof HTMLBRElement) {
        if (
          node.dataset.tail === undefined &&
          (node.nextSibling || node.dataset.break !== undefined)
        )
          text += "\n";
      } else if (node instanceof HTMLElement) {
        if (node !== field && node.previousSibling && node.tagName === "DIV")
          text += "\n";
        text += node.dataset.prefix ?? "";
        for (const child of node.childNodes) visit(child);
        text += node.dataset.suffix ?? "";
      }
    }
    visit(field);
    return { text, references };
  }

  function insert(field: HTMLElement, source: string) {
    const selection = field.ownerDocument.getSelection();
    if (!source || !selection?.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (!field.contains(range.commonAncestorContainer)) return;
    const host = render(summaryDraft(source, origin));
    range.deleteContents();
    const fragment = document.createDocumentFragment();
    // A trailing break only needs its empty caret line at the end of
    // the document. In the middle it would insert a second visual line.
    const after = range.cloneRange();
    after.setEnd(field, field.childNodes.length);
    if (
      host.lastElementChild?.hasAttribute("data-tail") &&
      !after.collapsed &&
      (after.toString() || field.lastElementChild?.hasAttribute("data-tail"))
    )
      host.lastElementChild.remove();
    while (host.firstChild) fragment.appendChild(host.firstChild);
    const last = fragment.lastChild;
    if (!last) return;
    range.insertNode(fragment);
    if (last instanceof HTMLBRElement && last.dataset.tail !== undefined)
      range.setStartBefore(last);
    else range.setStartAfter(last);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function removeChip(field: HTMLElement, type: string) {
    const backward = type === "deleteContentBackward";
    if (!backward && type !== "deleteContentForward") return false;
    const selection = field.ownerDocument.getSelection();
    if (!selection?.isCollapsed || !selection.rangeCount) return false;
    const range = selection.getRangeAt(0);
    const container = range.startContainer;
    if (!field.contains(container)) return false;
    const offset = range.startOffset;
    let neighbour: Node | null | undefined;
    if (container.nodeType === Node.TEXT_NODE) {
      if (offset !== (backward ? container.textContent?.length : 0))
        return false;
      neighbour = backward ? container.previousSibling : container.nextSibling;
    } else {
      neighbour = container.childNodes[backward ? offset - 1 : offset];
    }
    if (!neighbour || !links.has(neighbour)) return false;
    range.selectNode(neighbour);
    range.deleteContents();
    selection.collapse(range.startContainer, range.startOffset);
    return true;
  }

  return { render, read, insert, removeChip };
}

// Leave the first visible line intact below the tabs as the keyboard or
// error strip resizes the field. Never reposition a selection or IME range.
export function fitSummaryField(field: HTMLElement) {
  field.style.removeProperty("--ctx-line-rest");
  const selection = field.ownerDocument.getSelection();
  if (
    field.ownerDocument.activeElement !== field ||
    !selection?.isCollapsed ||
    !field.contains(selection.focusNode)
  )
    return;
  const node = selection.focusNode;
  const atEnd =
    (node === field && selection.focusOffset === field.childNodes.length) ||
    (node === field.lastChild &&
      node?.nodeType === Node.TEXT_NODE &&
      selection.focusOffset === node.textContent?.length);
  if (!atEnd) {
    revealSummaryCaret(field);
    return;
  }
  const overflow = field.scrollHeight - field.clientHeight;
  if (overflow > 0) {
    const line = Number.parseFloat(getComputedStyle(field).lineHeight);
    const remainder = overflow % line;
    if (remainder > 0.5 && field.clientHeight >= line + 28)
      field.style.setProperty("--ctx-line-rest", `${line - remainder}px`);
    field.scrollTop = field.scrollHeight;
  }
  field.toggleAttribute("data-more-above", field.scrollTop > 2);
}

// The native shells resize the actual viewport. Only scroll the field,
// never add a second keyboard offset or move the browser's marked range.
export function revealSummaryCaret(field: HTMLElement) {
  const selection = field.ownerDocument.getSelection();
  if (
    field.ownerDocument.activeElement !== field ||
    !selection?.isCollapsed ||
    !selection.rangeCount ||
    !field.contains(selection.focusNode)
  )
    return;
  const range = selection.getRangeAt(0);
  const box = field.getBoundingClientRect();
  const caret = range.getBoundingClientRect();
  if (!caret.height) {
    if (
      range.startContainer === field &&
      range.startOffset === field.childNodes.length
    )
      field.scrollTop = field.scrollHeight;
    return;
  }
  if (caret.bottom > box.bottom - 16)
    field.scrollTop += caret.bottom - box.bottom + 16;
  else if (caret.top < box.top + 16)
    field.scrollTop -= box.top + 16 - caret.top;
}
