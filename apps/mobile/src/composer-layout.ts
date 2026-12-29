import { type RefObject, useLayoutEffect } from "react";
import { fitFileLines } from "./composer-file-lines";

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

// A filtered match fills its surface. Keep a third person only when the
// whole row fits above the caret. Never take that space for the next group.
export function mentionRoom(
  available: number,
  heading: number,
  first: number,
  second: number,
  third = 0,
  insets = 8,
) {
  if (!heading) return suggestionRoom(available, 0, first + 2);
  const pair = first + second + insets;
  const rows = available >= heading + pair + third ? pair + third : pair;
  if (available < first + heading)
    return suggestionRoom(available, heading, rows);
  return suggestionRoom(
    available,
    heading,
    Math.min(rows, available - heading),
  );
}

export function formatSlots(room: number, hit: number, total: number) {
  const slots = Math.floor(room / hit);
  return slots >= total ? total : Math.max(1, slots - 1);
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

export function compactReply(space: number, font: number, hasFields: boolean) {
  return hasFields && space < 330 && font >= 24;
}

// Widths include the clear space around each pill. The date stays readable
// even when priority and status need their own line.
export function issueFieldFit(
  width: number,
  hit: number,
  font: number,
  priority: number,
  shortPriority: number,
  status: number,
  date: number,
) {
  const icon = Math.min(font, 24);
  const room = width - 16;
  const full = (text: number) => Math.max(hit, 28 + icon + 6 + text);
  const tight = (text: number) => Math.max(hit, 22 + icon + 4 + text);
  if (full(priority) + full(status) + full(date) <= room) return "full";
  if (tight(shortPriority) + tight(status) + tight(date) <= room)
    return "tight";
  if (font >= 24 && width <= 288) return "paired";
  if (hit + tight(status) + tight(date) <= room) return "priority-icon";
  if (2 * hit + tight(date) <= room) return "icons";
  return "paired";
}

function measureFields(fields: HTMLElement) {
  const context = document.createElement("canvas").getContext("2d");
  let last = "";
  return (font: number) => {
    const [priority, status, date] = fields.querySelectorAll(".m-issue-value");
    if (!context || !priority || !status || !date) return;
    const style = getComputedStyle(fields);
    const hit = Number.parseFloat(style.getPropertyValue("--m-hit"));
    const key = [
      fields.clientWidth,
      hit,
      font,
      priority.textContent,
      status.textContent,
      date.textContent,
    ].join("/");
    if (key === last) return;
    last = key;
    context.font = `500 ${font * 0.875}px ${style.fontFamily}`;
    const size = (text: string | null) => context.measureText(text ?? "").width;
    fields.dataset.fit = issueFieldFit(
      fields.clientWidth,
      hit,
      font,
      size(priority.textContent),
      size(
        fields.querySelector(".m-short-priority")?.textContent ??
          priority.textContent,
      ),
      size(status.textContent),
      size(date.textContent),
    );
  };
}

export function suggestionShift(
  top: number,
  height: number,
  viewport: number,
  heading: number,
) {
  if (top < heading || height > viewport - heading) return top - heading;
  return Math.max(0, top + height - viewport);
}

export function revealSuggestion(list: HTMLElement, row: HTMLElement) {
  const bounds = list.getBoundingClientRect();
  const item = row.getBoundingClientRect();
  const heading = list.matches(".m-mentions:not([data-tight])")
    ? (row.parentElement?.querySelector("h3")?.offsetHeight ?? 0)
    : 0;
  if (
    list.closest("[data-short-reply]") &&
    list.classList.contains("m-mentions")
  ) {
    if (item.left < bounds.left) list.scrollLeft += item.left - bounds.left - 4;
    else if (item.right > bounds.right)
      list.scrollLeft += item.right - bounds.right + 4;
  }
  const shift = suggestionShift(
    item.top - bounds.top - list.clientTop,
    item.height,
    list.clientHeight,
    heading,
  );
  if (shift) list.scrollTop += shift;

  // Arrow keys keep focus and the marked range in the editor.
  const current = list.querySelector<HTMLOutputElement>(".m-mention-current");
  const name = row.getAttribute("aria-label");
  if (current && name && current.value !== name) current.value = name;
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
  if (left < -0.5 || right < -0.5) {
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
      card.removeAttribute("data-scroll-uploads");
      card.removeAttribute("data-short-uploads");
      card.removeAttribute("data-pin-upload");
      root.removeAttribute("data-compact-tools");
      root.removeAttribute("data-short-reply");
      root.removeAttribute("data-compact-upload");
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
    const sizeFields = fields && measureFields(fields);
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
      const font = Number.parseFloat(getComputedStyle(editor).fontSize);
      const compact = compactReply(
        space,
        font,
        !!fields || !!actions?.querySelector(".m-mirror, .private-explain"),
      );
      const pin = root.hasAttribute("data-edit")
        ? null
        : uploads?.querySelector<HTMLElement>(".m-upload-pin");
      const clampUpload =
        !!pin &&
        space < 330 &&
        root.clientWidth <= 320 &&
        font <= 16 &&
        document.documentElement.dataset.platform === "android";
      const short = space < 270 && !root.hasAttribute("data-edit");
      root.toggleAttribute("data-short-reply", short);
      root.toggleAttribute(
        "data-compact-tools",
        compact && !tools?.querySelector(".private-toggle, .fixed-scope"),
      );
      root.toggleAttribute("data-compact-upload", clampUpload);
      sizeFields?.(font);
      fitFileLines(editor);
      line = Number.parseFloat(getComputedStyle(editor).lineHeight);
      if (!line || space <= 0) return;
      const firstField = fields?.firstElementChild;
      const lastField = fields?.querySelector("label");
      const listHeight = panel && list ? list.offsetHeight : 0;
      const extra = root.offsetHeight - card.offsetHeight - listHeight;
      // The user must be able to scroll back to the full name and Remove,
      // even when the keyboard leaves less than one tile above the draft.
      const attached = uploads?.querySelector<HTMLElement>(".m-upload-list");
      const free = space - extra - (tools?.offsetHeight ?? 0);
      const shortUploads = !!attached && !pin && font < 24 && space < 330;
      card.toggleAttribute("data-short-uploads", shortUploads);
      const extras =
        fields ??
        actions?.querySelector<HTMLElement>(".m-mirror, .private-explain");
      const scrollUploads =
        !!attached?.offsetHeight &&
        !pin &&
        attached.offsetHeight + (extras?.offsetHeight ?? 0) + line + 14 > free;
      card.toggleAttribute("data-scroll-uploads", scrollUploads);
      if (scrollUploads)
        px(
          card,
          "--editor-room",
          Math.max(line, free - (shortUploads ? 26 : 0)),
        );
      card.toggleAttribute(
        "data-wrap-fields",
        scrollUploads ||
          (!!firstField &&
            !!lastField &&
            lastField.getBoundingClientRect().top >
              firstField.getBoundingClientRect().top + 1),
      );
      const rest = card.scrollHeight - editor.offsetHeight;
      const mentions = list?.classList.contains("m-mentions");
      const enlarged = font >= 24;
      if (mentions) list?.toggleAttribute("data-enlarged", enlarged);
      const rows = list?.querySelectorAll<HTMLElement>(".m-row");
      const title = list?.querySelector("h3");
      const style = title && getComputedStyle(title);
      // Even when hidden in tight space, use the normal heading metrics
      // so we can bring it back on the next viewport or font change.
      const heading = style
        ? Number.parseFloat(style.lineHeight) +
          Number.parseFloat(style.paddingTop) +
          Number.parseFloat(style.paddingBottom)
        : 0;
      const aboveLine = space - extra - rest - line;
      const { reserve, tight } =
        short && mentions && rows?.[0]
          ? {
              reserve: Math.max(
                0,
                Math.min(aboveLine, rows[0].offsetHeight + 6),
              ),
              tight: true,
            }
          : rows?.[0] && mentions
            ? mentionRoom(
                aboveLine,
                heading,
                rows[0].offsetHeight,
                rows[1]?.offsetHeight ?? 0,
                rows[2]?.parentElement?.classList.contains("m-mention-people")
                  ? rows[2].offsetHeight
                  : 0,
                enlarged ? 8 : 10,
              )
            : suggestionRoom(
                aboveLine,
                heading,
                rows?.[0]
                  ? 14 + rows[0].offsetHeight * Math.min(1.5, rows.length)
                  : list
                    ? list.scrollHeight + 2
                    : 0,
              );
      list?.toggleAttribute("data-tight", tight);
      const available = space - extra - reserve;
      const upload = uploadRoom(
        available,
        pin && !clampUpload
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
      const lines =
        compact || short ? 1 : editorLines(space, room, line, !!list, keep);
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
              tools.clientWidth -
                (tools.querySelector<HTMLElement>(
                  ".private-toggle,.fixed-scope",
                )?.offsetWidth ?? 0),
              hit,
              icon.getBoundingClientRect().width,
              label.getBoundingClientRect().width,
            ),
        );
        if (strip?.clientWidth) {
          const focused = strip.querySelector<HTMLElement>("button:focus");
          if (focused) revealTool(focused);
        }
      }
      edges();
      if (
        !clampUpload ||
        !uploads?.querySelector('.m-upload-count[aria-expanded="true"]')
      )
        revealCaret(editor, card, line);
    };
    // Reflowing a wrapped token can resize the editor, its card and its
    // scrollport together. Never write their sizes inside resize delivery.
    let frame = 0;
    const resize = new ResizeObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        fit();
      });
    });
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
          ((root.hasAttribute("data-recovery") ||
            root.hasAttribute("data-compact-tools") ||
            root.hasAttribute("data-short-reply")) &&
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
    if (list)
      contents.observe(list, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    if (actions) contents.observe(actions, { childList: true });
    // Pinned uploads use display: contents. Their own box does not resize
    // when a blocked send adds a line inside the attachment tile.
    if (uploads)
      contents.observe(uploads, {
        childList: true,
        subtree: true,
        attributeFilter: ["aria-expanded"],
      });
    if (fields)
      contents.observe(fields, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    const moveCaret = () => {
      if (
        (root.hasAttribute("data-recovery") ||
          root.hasAttribute("data-compact-tools") ||
          root.hasAttribute("data-short-reply")) &&
        document.activeElement === editor
      )
        typing();
    };
    editor.addEventListener("input", typing);
    const refreshFiles = () => fitFileLines(editor, true);
    document.fonts.addEventListener("loadingdone", refreshFiles);
    if (tail) document.addEventListener("selectionchange", moveCaret);
    card.addEventListener("scroll", edges);
    window.visualViewport?.addEventListener("resize", fit);
    fit();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      contents.disconnect();
      editor.removeEventListener("input", typing);
      document.fonts.removeEventListener("loadingdone", refreshFiles);
      document.removeEventListener("selectionchange", moveCaret);
      tail?.style.removeProperty("--delivery-trim");
      card.removeEventListener("scroll", edges);
      window.visualViewport?.removeEventListener("resize", fit);
    };
  }, [dock, input, expanded, toolbar, hasIssue, trigger, placeholder]);
}
