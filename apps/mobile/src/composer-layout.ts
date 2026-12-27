import { type RefObject, useLayoutEffect } from "react";

// Work from the resized page. The native host already accounts for the IME,
// accessory bar and system bars, so the keyboard must never be subtracted twice.
export function editorLines(
  space: number,
  available: number,
  line: number,
  listOpen: boolean,
  keep = 0,
) {
  const normal = Math.min(6, Math.max(3, Math.floor((space * 0.28) / line)));
  const floor = listOpen || (available >= line && available < 2 * line) ? 1 : 2;
  return Math.max(
    floor,
    Math.min(normal, Math.floor((available - keep) / line)),
  );
}

// Both streams leave 20px after the last action with the keyboard up.
// Give back at most 12px to fit the last line of ink above two draft lines.
// Measure to the actions, not to a stream end already shortened by this fit.
export function deliveryClearance(
  feedback: number,
  bodyLine: number,
  bodyFont: number,
  remaining: number,
) {
  const ink = bodyLine - Math.max(0, (bodyLine - bodyFont) / 2);
  const needed = Math.ceil(ink + feedback + 20);
  const trim = Math.min(12, Math.max(0, Math.ceil(needed - remaining)));
  return { keep: needed - trim, trim };
}

// Only the last row can compete with the next draft. The timeline owns
// scroll position and decides whether its reader is following the end.
function recoverySpace(
  tail: HTMLElement | null | undefined,
  remaining: number,
) {
  const none = { keep: 0, trim: 0 };
  if (!tail || tail.hidden) return none;
  const last = tail.lastElementChild?.lastElementChild;
  const recovery = last
    ? last.matches(".m-delivery-undo")
      ? last
      : last.querySelector(".m-delivery-error")
    : tail.previousElementSibling?.querySelector(".m-delete-feedback");
  const stream = recovery?.closest(".m-stream");
  if (!stream || !recovery) return none;
  const box = recovery.getBoundingClientRect();
  const body = recovery.previousElementSibling;
  if (
    tail.hasAttribute("data-delivery-keyboard") &&
    body?.classList.contains("m-pending-body")
  ) {
    const style = getComputedStyle(body);
    return deliveryClearance(
      box.bottom - body.getBoundingClientRect().bottom,
      Number.parseFloat(style.lineHeight),
      Number.parseFloat(style.fontSize),
      remaining,
    );
  }
  let top = box.top;
  if (body?.classList.contains("m-pending-body")) {
    const text = body.getBoundingClientRect();
    top = Math.max(
      text.top,
      text.bottom - Number.parseFloat(getComputedStyle(body).lineHeight),
    );
  }
  return {
    keep: Math.max(0, Math.ceil(stream.getBoundingClientRect().bottom - top)),
    trim: 0,
  };
}

// A pinned failure, one complete draft line and the actions take priority.
// Let finished files scroll behind the failure before hiding the conversation.
export function uploadRoom(
  available: number,
  pinned: number,
  line: number,
  actions: number,
) {
  const minimum = pinned + line + actions;
  if (!pinned || minimum > available) return { pin: false, reserve: 0 };
  return {
    pin: true,
    reserve: Math.min(available - minimum, Math.max(line + 32, 2 * line)),
  };
}

export function uploadInset(card: HTMLElement) {
  return card.hasAttribute("data-pin-upload")
    ? (card.querySelector<HTMLElement>(".m-upload-pin")?.offsetHeight ?? 0)
    : 0;
}

// Reserve the first group and a scroll cue, yielding the heading only
// when even one line of the draft would otherwise be pushed out.
export function suggestionRoom(
  available: number,
  heading: number,
  rows: number,
) {
  const tight = heading > 0 && available < rows + heading;
  const minimum = rows + (tight ? 0 : heading);
  return { tight, reserve: Math.max(0, Math.min(minimum, available)) };
}

export function stripPitch(width: number, hit: number, tools: number) {
  const fit = width / hit;
  if (fit >= tools) return hit;
  const whole = Math.floor(fit);
  const part = fit - whole;
  if (part >= 0.3 && part <= 0.8) return hit;
  const shown = part < 0.3 ? whole - 0.5 : whole + 0.5;
  return shown >= 2.5 ? width / shown : hit;
}

// Attach, Formatting, Mention and Send keep their full touch targets.
// Measure the uncollapsed label even while the button is icon-only.
export function issueLabelFits(
  width: number,
  hit: number,
  icon: number,
  label: number,
) {
  const insets = 4 + 2;
  const pill = 10 + icon + 6 + label + 10;
  return insets + 4 * hit + pill <= width;
}

function stripEdges(strip: HTMLElement) {
  strip.toggleAttribute("data-left", strip.scrollLeft > 2);
  strip.toggleAttribute(
    "data-right",
    strip.scrollWidth - strip.scrollLeft - strip.clientWidth > 2,
  );
}

// Only scroll the tool strip. scrollIntoView can also move the card and
// the conversation, especially when the software keyboard is visible.
export function revealTool(button: HTMLElement) {
  const strip = button.parentElement;
  if (!strip?.classList.contains("m-format")) return;
  const tool = button.getBoundingClientRect();
  const box = strip.getBoundingClientRect();
  if (!tool.width || !box.width) return;
  const left = tool.left - box.left;
  const right = box.right - tool.right;
  if (left < 24 || right < 24) {
    const leadingTools = Math.floor((box.width / tool.width - 1) / 2);
    strip.scrollLeft += left - Math.max(0, leadingTools) * tool.width;
  }
}

// A collapsed range can be shorter than its line box. Scrolling by the
// glyph overflow alone leaves the next visible line partially clipped.
export function caretOffset(
  top: number,
  height: number,
  viewport: number,
  line: number,
) {
  const inset = Math.max(0, (line - height) / 2);
  const bottom = top + height + inset;
  if (bottom > viewport + 0.5) return Math.round(bottom - viewport);
  if (top < inset - 0.5) return Math.round(top - inset);
  return 0;
}

function revealCaret(editor: HTMLElement, card: HTMLElement, line: number) {
  const selection = editor.ownerDocument.getSelection();
  if (
    !selection?.rangeCount ||
    !selection.isCollapsed ||
    !editor.contains(selection.anchorNode) ||
    document.activeElement !== editor
  )
    return;
  const range = selection.getRangeAt(0);
  const text = editor.getBoundingClientRect();
  let caret = range.getBoundingClientRect();
  if (caret.height) {
    const shift = caretOffset(
      caret.top - text.top,
      caret.height,
      text.height,
      line,
    );
    if (shift) {
      editor.scrollTop += shift;
      caret = range.getBoundingClientRect();
    }
  } else {
    // WebKit can report no rectangle after an atomic mention or a final break.
    const tail = range.cloneRange();
    tail.setEnd(editor, editor.childNodes.length);
    if (tail.toString().trim()) return;
    editor.scrollTop = editor.scrollHeight;
    caret = new DOMRect(text.left, text.bottom - line, 0, line);
  }
  if (card.scrollHeight <= card.clientHeight) return;
  const tools = card.querySelector(
    card.hasAttribute("data-wrap-fields")
      ? ".m-compose-tools"
      : ".m-compose-actions",
  );
  if (!tools) return;
  const top = card.getBoundingClientRect().top + uploadInset(card);
  const bottom = tools.getBoundingClientRect().top;
  const shift = caretOffset(caret.top - top, caret.height, bottom - top, line);
  if (shift) card.scrollTop += shift;
}

function px(element: HTMLElement, name: string, size: number) {
  const value = `${size}px`;
  if (element.style.getPropertyValue(name) !== value)
    element.style.setProperty(name, value);
}

export function useComposerLayout(
  dock: RefObject<HTMLElement | null>,
  input: RefObject<HTMLElement | null>,
  expanded: boolean,
  toolbar: boolean,
  hasIssue: boolean,
  trigger: string | undefined,
  placeholder: string | undefined,
) {
  useLayoutEffect(() => {
    const root = dock.current;
    const editor = input.current;
    const card = root?.querySelector<HTMLElement>(".m-compose-card");
    if (!root || !editor || !card) return;
    const canvas =
      placeholder && editor.dataset.shortPlaceholder
        ? document.createElement("canvas").getContext("2d")
        : null;
    const measurePlaceholder = () => {
      if (!editor.dataset.shortPlaceholder || !placeholder) {
        editor.removeAttribute("data-short");
        return;
      }
      const style = getComputedStyle(editor);
      if (!canvas) return;
      canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      editor.toggleAttribute(
        "data-short",
        canvas.measureText(placeholder).width >
          editor.clientWidth - Number.parseFloat(style.paddingRight),
      );
    };
    if (!expanded) {
      card.removeAttribute("data-more-above");
      card.removeAttribute("data-more-below");
      card.removeAttribute("data-wrap-fields");
      card.removeAttribute("data-pin-upload");
      root.removeAttribute("data-recovery");
      root.style.removeProperty("--compose-list");
      root.style.removeProperty("--compose-lines");
      const size = new ResizeObserver(measurePlaceholder);
      size.observe(editor);
      measurePlaceholder();
      return () => size.disconnect();
    }
    const page = root.parentElement;
    const scroll = page?.querySelector<HTMLElement>(":scope > .m-scroll");
    const panel = page?.closest<HTMLElement>(".m-sheet-panel");
    const tail = root.hasAttribute("data-edit")
      ? null
      : scroll?.querySelector<HTMLElement>(".m-stream-tail");
    const tools = card.querySelector<HTMLElement>(".m-compose-tools");
    const actions = card.querySelector<HTMLElement>(".m-compose-actions");
    const uploads = card.querySelector<HTMLElement>(".m-uploads");
    const fields = hasIssue
      ? card.querySelector<HTMLElement>(".m-issue-fields")
      : null;
    const list = trigger
      ? root.querySelector<HTMLElement>(".m-suggestions")
      : null;
    const strip = toolbar ? card.querySelector<HTMLElement>(".m-format") : null;
    const edges = () => {
      card.toggleAttribute("data-more-above", card.scrollTop > 2);
      card.toggleAttribute(
        "data-more-below",
        card.scrollHeight - card.clientHeight - card.scrollTop > 2,
      );
      if (strip) stripEdges(strip);
      if (fields) stripEdges(fields);
    };
    let line = 0;
    const fit = () => {
      if (!root.clientWidth) return;
      measurePlaceholder();
      let space =
        page && scroll
          ? page.getBoundingClientRect().bottom -
            scroll.getBoundingClientRect().top
          : (window.visualViewport?.height ?? window.innerHeight);
      // In the edit sheet the results need real space in its scrollport.
      // Use its maximum height, not its current content-driven height.
      if (panel && page && !scroll) {
        const limit = Number.parseFloat(getComputedStyle(panel).maxHeight);
        const chrome = panel.offsetHeight - page.clientHeight;
        const padding = Number.parseFloat(getComputedStyle(page).paddingBottom);
        space = Math.min(space, limit || space) - chrome - padding;
      }
      line = Number.parseFloat(getComputedStyle(editor).lineHeight);
      if (!line || space <= 0) return;
      // A wrapped fallback must not cover the entire editing viewport.
      const firstField = fields?.firstElementChild;
      const lastField = fields?.lastElementChild;
      card.toggleAttribute(
        "data-wrap-fields",
        !!firstField &&
          !!lastField &&
          lastField.getBoundingClientRect().top >
            firstField.getBoundingClientRect().top + 1,
      );
      const listHeight = panel && list ? list.offsetHeight : 0;
      const extra = root.offsetHeight - card.offsetHeight - listHeight;
      const rest = card.scrollHeight - editor.offsetHeight;
      const rows = list?.querySelectorAll<HTMLElement>(".m-row");
      const title = list?.querySelector("h3");
      const heading = title
        ? Number.parseFloat(getComputedStyle(title).lineHeight) + 12
        : 0;
      const { reserve, tight } = suggestionRoom(
        space - extra - rest - line,
        heading,
        rows?.[0]
          ? 14 + rows[0].offsetHeight * Math.min(1.5, rows.length)
          : list
            ? list.scrollHeight + 2
            : 0,
      );
      list?.toggleAttribute("data-tight", tight);
      const available = space - extra - reserve;
      const pin = root.hasAttribute("data-edit")
        ? null
        : uploads?.querySelector<HTMLElement>(".m-upload-pin");
      const upload = uploadRoom(
        available,
        pin
          ? pin.offsetHeight + (card.hasAttribute("data-pin-upload") ? 0 : 8)
          : 0,
        line,
        actions?.offsetHeight ?? 0,
      );
      const room = available - rest - upload.reserve;
      const { keep, trim } = recoverySpace(
        tail,
        room - Math.min(editor.scrollHeight, 2 * line),
      );
      const lines = editorLines(space, room, line, !!list, keep);
      if (tail && trim) px(tail, "--delivery-trim", trim);
      else tail?.style.removeProperty("--delivery-trim");
      root.toggleAttribute("data-recovery", keep > 0);
      card.toggleAttribute("data-pin-upload", upload.pin);
      px(root, "--compose-space", space);
      px(root, "--compose-extras", extra + upload.reserve);
      px(root, "--compose-list", reserve);
      px(root, "--compose-lines", line * lines);
      if (list) {
        const above = Math.max(0, space - extra - card.offsetHeight);
        px(
          root,
          "--compose-suggestions",
          Math.min(278, above, Math.max(above * 0.72 + 2, reserve)),
        );
      }
      if (tools) {
        const hit = Number.parseFloat(
          getComputedStyle(tools).getPropertyValue("--m-hit"),
        );
        const issue = tools.querySelector<HTMLElement>(".m-type");
        const icon = issue?.querySelector("svg");
        const label = issue?.querySelector("span");
        root.toggleAttribute(
          "data-narrow-tools",
          !!icon &&
            !!label &&
            !issueLabelFits(
              tools.clientWidth,
              hit,
              icon.getBoundingClientRect().width,
              label.getBoundingClientRect().width,
            ),
        );
        if (strip?.clientWidth) {
          px(
            strip,
            "--pitch",
            stripPitch(strip.clientWidth, hit, strip.childElementCount),
          );
          const focused = strip.querySelector<HTMLElement>("button:focus");
          if (focused) revealTool(focused);
        }
      }
      edges();
      revealCaret(editor, card, line);
    };
    const resize = new ResizeObserver(fit);
    for (const el of [
      page,
      scroll,
      tail,
      tail?.closest(".m-stream"),
      root,
      card,
      editor,
      list,
      strip,
      tools,
      actions,
      fields,
      uploads,
    ]) {
      if (el) resize.observe(el);
    }
    if (fields) {
      for (const field of fields.children) resize.observe(field);
    }
    const typing = () => {
      if (
        line &&
        (card.scrollHeight > card.clientHeight ||
          (root.hasAttribute("data-recovery") &&
            editor.scrollHeight > editor.clientHeight))
      )
        revealCaret(editor, card, line);
    };
    // Fields or results can change without resizing a clipped card or list.
    // Do not watch the browser's composing text nodes.
    const contents = new MutationObserver(fit);
    contents.observe(card, { childList: true });
    if (tail)
      contents.observe(tail, {
        attributeFilter: ["hidden", "data-delivery-keyboard"],
      });
    if (list) contents.observe(list, { childList: true });
    if (actions) contents.observe(actions, { childList: true });
    // Pinned uploads use display: contents. Their own box does not resize
    // when a blocked send adds a line inside the attachment tile.
    if (uploads) contents.observe(uploads, { childList: true, subtree: true });
    fields?.addEventListener("scroll", edges);
    const moveCaret = () => {
      if (
        root.hasAttribute("data-recovery") &&
        document.activeElement === editor
      )
        typing();
    };
    editor.addEventListener("input", typing);
    if (tail) document.addEventListener("selectionchange", moveCaret);
    card.addEventListener("scroll", edges);
    strip?.addEventListener("scroll", edges);
    window.visualViewport?.addEventListener("resize", fit);
    fit();
    return () => {
      resize.disconnect();
      contents.disconnect();
      fields?.removeEventListener("scroll", edges);
      editor.removeEventListener("input", typing);
      document.removeEventListener("selectionchange", moveCaret);
      tail?.style.removeProperty("--delivery-trim");
      card.removeEventListener("scroll", edges);
      strip?.removeEventListener("scroll", edges);
      window.visualViewport?.removeEventListener("resize", fit);
    };
  }, [dock, input, expanded, toolbar, hasIssue, trigger, placeholder]);
}
