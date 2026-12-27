import { type RefObject, useLayoutEffect } from "react";

// Work from the resized page. The native host already accounts for the IME,
// accessory bar and system bars, so the keyboard must never be subtracted twice.
export function editorLines(
  space: number,
  available: number,
  line: number,
  listOpen: boolean,
) {
  const normal = Math.min(6, Math.max(3, Math.floor((space * 0.28) / line)));
  const floor = listOpen || (available >= line && available < 2 * line) ? 1 : 2;
  return Math.max(floor, Math.min(normal, Math.floor(available / line)));
}

function revealCaret(editor: HTMLElement, card: HTMLElement) {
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
    if (caret.bottom > text.bottom)
      editor.scrollTop += caret.bottom - text.bottom;
    else if (caret.top < text.top) editor.scrollTop -= text.top - caret.top;
    caret = range.getBoundingClientRect();
  } else {
    // WebKit can report no rectangle after an atomic mention or a final break.
    const tail = range.cloneRange();
    tail.setEnd(editor, editor.childNodes.length);
    if (tail.toString().trim()) return;
    editor.scrollTop = editor.scrollHeight;
    caret = text;
  }
  const tools = card.querySelector(".m-compose-tools");
  if (!tools || card.scrollHeight <= card.clientHeight) return;
  const top = card.getBoundingClientRect().top;
  const bottom = tools.getBoundingClientRect().top;
  if (caret.bottom > bottom) card.scrollTop += caret.bottom - bottom;
  else if (caret.top < top) card.scrollTop -= top - caret.top;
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
      root.style.removeProperty("--compose-list");
      root.style.removeProperty("--compose-lines");
      const size = new ResizeObserver(measurePlaceholder);
      size.observe(editor);
      measurePlaceholder();
      return () => size.disconnect();
    }
    const page = root.parentElement;
    const scroll = page?.querySelector<HTMLElement>(":scope > .m-scroll");
    const tools = card.querySelector<HTMLElement>(".m-compose-tools");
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
      if (strip) {
        strip.toggleAttribute("data-left", strip.scrollLeft > 2);
        strip.toggleAttribute(
          "data-right",
          strip.scrollWidth - strip.scrollLeft - strip.clientWidth > 2,
        );
      }
    };
    const fit = () => {
      if (!root.clientWidth) return;
      measurePlaceholder();
      const space =
        page && scroll
          ? page.getBoundingClientRect().bottom -
            scroll.getBoundingClientRect().top
          : (window.visualViewport?.height ?? window.innerHeight);
      const line = Number.parseFloat(getComputedStyle(editor).lineHeight);
      if (!line || space <= 0) return;
      const extra = root.offsetHeight - card.offsetHeight;
      const rest = card.scrollHeight - editor.offsetHeight;
      const first = list?.querySelector<HTMLElement>(".m-row");
      const title = list?.querySelector("h3");
      const minimum = list
        ? first
          ? 14 +
            (title?.offsetHeight ?? 0) +
            first.offsetHeight *
              (list.querySelector(".m-row ~ .m-row") ? 1.5 : 1)
          : list.scrollHeight + 2
        : 0;
      const reserve = Math.max(
        0,
        Math.min(minimum, space - extra - rest - line),
      );
      const room = space - extra - rest - reserve;
      const lines = editorLines(space, room, line, !!list);
      px(root, "--compose-space", space);
      px(root, "--compose-extras", extra);
      px(root, "--compose-list", reserve);
      px(root, "--compose-lines", line * lines);
      if (list) {
        const above = space - root.offsetHeight;
        px(
          root,
          "--compose-suggestions",
          Math.min(278, Math.max(above * 0.72, Math.min(above, minimum))),
        );
      }
      if (tools) {
        const hit = Number.parseFloat(
          getComputedStyle(tools).getPropertyValue("--m-hit"),
        );
        const issue = tools.querySelector<HTMLElement>(".m-type");
        if (issue && root.hasAttribute("data-narrow-tools"))
          root.removeAttribute("data-narrow-tools");
        root.toggleAttribute(
          "data-narrow-tools",
          !!issue && 4 + 4 * hit + 2 + issue.offsetWidth > tools.clientWidth,
        );
        if (strip?.clientWidth) {
          const count = strip.clientWidth / hit;
          const whole = Math.floor(count);
          const fraction = count - whole;
          const shown =
            fraction < 0.3 ? whole - 0.5 : fraction > 0.8 ? whole + 0.5 : count;
          px(
            strip,
            "--pitch",
            shown >= 2.5 && count < strip.childElementCount
              ? strip.clientWidth / shown
              : hit,
          );
        }
      }
      edges();
      revealCaret(editor, card);
    };
    const resize = new ResizeObserver(fit);
    for (const el of [page, scroll, root, card, editor, list, strip, tools]) {
      if (el) resize.observe(el);
    }
    // The result count can change without a height change on a clipped list.
    const results = list && new MutationObserver(fit);
    if (list) results?.observe(list, { childList: true });
    card.addEventListener("scroll", edges);
    strip?.addEventListener("scroll", edges);
    window.visualViewport?.addEventListener("resize", fit);
    fit();
    return () => {
      resize.disconnect();
      results?.disconnect();
      card.removeEventListener("scroll", edges);
      strip?.removeEventListener("scroll", edges);
      window.visualViewport?.removeEventListener("resize", fit);
    };
  }, [dock, input, expanded, toolbar, trigger, placeholder]);
}
