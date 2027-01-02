// A portal outside a floating pane can move focus out of the editor. Keep
// the menu in its composer and translate the live caret into local points.
export function anchorMentionMenu(menu: HTMLDivElement | null) {
  const composer = menu?.closest<HTMLElement>("[data-ipad-composer]");
  const field = composer?.querySelector<HTMLElement>(
    '[contenteditable="true"]',
  );
  if (!menu || !composer || !field) return;
  const pane =
    composer.closest<HTMLElement>("[data-frame]") ?? composer.parentElement;
  const viewport = window.visualViewport;
  const scrollport = field.closest<HTMLElement>('[data-slot="composer-field"]');
  let frame = 0;
  const place = () => {
    frame = 0;
    const box = composer.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const bounds = pane?.getBoundingClientRect();
    const editor = field.getBoundingClientRect();
    const selection = document.getSelection();
    let caret: DOMRect | undefined;
    if (selection?.rangeCount && field.contains(selection.focusNode)) {
      const range = selection.getRangeAt(0).cloneRange();
      range.collapse(false);
      caret = range.getClientRects()[0];
    }
    if (
      caret?.height &&
      scrollport &&
      scrollport.clientHeight <= 24 &&
      scrollport.scrollHeight > scrollport.clientHeight
    ) {
      // Center the one visible line after a keyboard resize. Do not let
      // WebKit leave half of the preceding line peeking below the card.
      const port = scrollport.getBoundingClientRect();
      const offset = caret.top + caret.height / 2 - port.top - port.height / 2;
      // Manual scrolling to another line never changes the selection.
      if (Math.abs(offset) > 1 && Math.abs(offset) < port.height / 2) {
        const before = scrollport.scrollTop;
        scrollport.scrollTop += Math.round(offset);
        caret.y -= scrollport.scrollTop - before;
      }
    }
    const anchor = caret?.height ? caret : editor;
    const viewLeft = viewport?.offsetLeft ?? 0;
    const left = Math.max(bounds?.left ?? box.left, viewLeft) + 8;
    const right =
      Math.min(
        bounds?.right ?? box.right,
        viewLeft + (viewport?.width ?? window.innerWidth),
      ) - 8;
    const top = Math.max(bounds?.top ?? 0, viewport?.offsetTop ?? 0) + 8;
    const width = Math.min(304, Math.max(0, right - left));
    const x = Math.max(left, Math.min(anchor.left - 16, right - width));
    const y = Math.min(anchor.top, editor.bottom) - 6;
    menu.style.width = `${width}px`;
    menu.style.left = `${x - box.left - composer.clientLeft}px`;
    menu.style.bottom = `${box.top + composer.clientTop + composer.clientHeight - y}px`;
    menu.style.maxHeight = `${Math.max(0, Math.min(254, y - top))}px`;
    const active = menu.querySelector('[role="option"][aria-selected="true"]');
    if (!active) return;
    const row = active.getBoundingClientRect();
    const list = menu.getBoundingClientRect();
    if (row.bottom > list.bottom - 4)
      menu.scrollTop += row.bottom - list.bottom + 4;
    else if (row.top < list.top + 4) menu.scrollTop -= list.top + 4 - row.top;
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(place);
  };
  function scroll(event: Event) {
    if (event.target instanceof Node && menu?.contains(event.target)) return;
    schedule();
  }
  const resize = new ResizeObserver(schedule);
  for (const element of [composer, field, pane])
    if (element) resize.observe(element);
  const changes = new MutationObserver(schedule);
  changes.observe(menu, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["aria-selected"],
  });
  document.addEventListener("selectionchange", schedule);
  document.addEventListener("scroll", scroll, true);
  field.addEventListener("input", schedule);
  viewport?.addEventListener("resize", schedule);
  viewport?.addEventListener("scroll", schedule);
  place();
  return () => {
    resize.disconnect();
    changes.disconnect();
    document.removeEventListener("selectionchange", schedule);
    document.removeEventListener("scroll", scroll, true);
    field.removeEventListener("input", schedule);
    viewport?.removeEventListener("resize", schedule);
    viewport?.removeEventListener("scroll", schedule);
    cancelAnimationFrame(frame);
  };
}
