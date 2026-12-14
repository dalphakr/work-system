import { z } from "zod";

// The host owns the member, frame, file, revision and plugin release binding.
// Never persist document text, search strings, paths or URLs here.
const position = z.object({
  v: z.literal(1),
  page: z.number().int().positive(),
  y: z.number().min(0).max(1),
  x: z.number().min(0).max(1),
  zoom: z.number().min(0.5).max(5),
  atTop: z.boolean(),
});
type Position = z.infer<typeof position>;

declare global {
  interface Window {
    openai?: {
      widgetState: unknown;
      setWidgetState(value: Position): Promise<void>;
    };
  }
}

export function readPosition(total: number, requested?: number) {
  const saved = position.safeParse(window.openai?.widgetState).data;
  if (!saved || saved.page > total) return;
  if (requested !== undefined && requested !== saved.page) return;
  return saved;
}

function measure(
  scroller: HTMLElement,
  pages: HTMLElement[],
  zoom: number,
): Position | undefined {
  const middle =
    scroller.getBoundingClientRect().top + scroller.clientHeight / 2;
  // Page wrappers are in scroll order. Avoid a full layout scan on every frame.
  let lo = 0;
  let hi = pages.length;
  while (lo < hi) {
    const pivot = Math.floor((lo + hi) / 2);
    const candidate = pages[pivot];
    if (candidate && candidate.getBoundingClientRect().top <= middle)
      lo = pivot + 1;
    else hi = pivot;
  }
  const index = lo - 1;
  const page = pages[index];
  if (!page || !scroller.clientHeight || !page.offsetHeight) return;
  const rect = page.getBoundingClientRect();
  return {
    v: 1,
    page: index + 1,
    y: Math.min(1, Math.max(0, (middle - rect.top) / rect.height)),
    x: Math.max(
      0,
      Math.min(
        1,
        scroller.scrollLeft /
          Math.max(1, scroller.scrollWidth - scroller.clientWidth),
      ),
    ),
    zoom,
    atTop: scroller.scrollTop === 0,
  };
}

// Anchor to a point on the actual page. The height of preceding pages can
// change after a jump as the canvas dimensions become available.
export function trackPosition(
  initial: Position | undefined,
  notify: (page: number) => void,
) {
  const pages = Array.from(
    document.querySelectorAll<HTMLElement>("[data-pdf-page]"),
  );
  const scroller = pages[0]?.parentElement;
  if (!scroller) return;
  let anchor = initial;
  let requested: number | undefined;
  let reported = initial?.page;
  // A UI scroll notification and our saved position can describe the same
  // gesture. Keep one page report for both, including a jump from a link.
  function report(page: number) {
    if (reported === page) return;
    reported = page;
    notify(page);
  }
  let zoom = 1;
  let pending = 0;
  let disposed = false;
  let reading: "horizontal" | "both" | undefined;
  // Layout and asynchronous page sizing also generate scroll events. They
  // must not replace the saved point with an intermediate pixel offset.
  function begin(horizontal = false) {
    requested = undefined;
    reading = horizontal ? "horizontal" : "both";
  }
  function wheel(event: WheelEvent) {
    if (event.ctrlKey || event.defaultPrevented) return;
    if (!event.deltaY && !event.deltaX) return;
    begin(!event.deltaY);
    // WebKit can deliver the scroll before the wheel. Reconcile a page
    // already crossed in that direction even if there is no further scroll.
    if (!scroller || pending) return;
    const point = measure(scroller, pages, zoom);
    if (
      point &&
      (event.deltaY
        ? Math.sign(point.page - (reported ?? 1)) === Math.sign(event.deltaY)
        : point.x !== (anchor?.x ?? 0))
    )
      scroll();
  }
  function end() {
    reading = undefined;
  }
  function key(event: KeyboardEvent) {
    if (
      [
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
        "Home",
        "End",
        "PageUp",
        "PageDown",
        " ",
      ].includes(event.key)
    )
      begin();
  }
  function pointer(event: PointerEvent) {
    if (event.target === scroller || event.pointerType !== "mouse") begin();
  }
  function restore() {
    if (!scroller?.clientHeight) return;
    // A shared page link has no widget state. The initial top alignment
    // can land the viewport midpoint on a later page after decoding.
    if (!anchor && requested !== undefined)
      anchor = destination(measure(scroller, pages, zoom), requested);
    if (!anchor) return;
    const page = pages[anchor.page - 1];
    if (!page?.offsetHeight) return;
    const rect = page.getBoundingClientRect();
    scroller.scrollTop = anchor.atTop
      ? 0
      : scroller.scrollTop +
        rect.top -
        scroller.getBoundingClientRect().top +
        rect.height * anchor.y -
        scroller.clientHeight / 2;
    scroller.scrollLeft =
      anchor.x * (scroller.scrollWidth - scroller.clientWidth);
  }
  const resize = new ResizeObserver(restore);
  resize.observe(scroller);
  for (const page of pages) resize.observe(page);
  // The footer and position store both follow the viewport midpoint. Only
  // recenter when top alignment puts that point outside the requested page.
  function destination(point: Position | undefined, target?: number) {
    if (!point || !target || point.page === target || !pages[target - 1])
      return;
    return { ...point, page: target, y: 0.5, atTop: false };
  }
  function save(target?: number) {
    if (disposed || !scroller?.clientHeight) return;
    if (target !== undefined) {
      requested = undefined;
      end();
      cancelAnimationFrame(pending);
      pending = 0;
    }
    const point = measure(scroller, pages, zoom);
    const centered = destination(point, target);
    const next = centered ?? point;
    if (!next) return;
    anchor = next;
    if (centered) restore();
    void window.openai?.setWidgetState(next).catch(() => {});
    return next;
  }
  function scroll() {
    if (!reading || pending) return;
    const horizontal = reading === "horizontal";
    pending = requestAnimationFrame(() => {
      pending = 0;
      const point = save();
      if (point && !horizontal) report(point.page);
    });
  }
  function scale(value: number) {
    if (value === zoom) return;
    if (scroller) anchor = measure(scroller, pages, value) ?? anchor;
    zoom = value;
    for (const page of pages)
      page.style.width = zoom === 1 ? "" : `${zoom * 100}%`;
    restore();
    if (anchor) save();
  }
  if (initial) {
    zoom = initial.zoom;
    if (zoom !== 1)
      for (const page of pages) page.style.width = `${zoom * 100}%`;
    restore();
  }
  scroller.addEventListener("wheel", wheel, { passive: true });
  scroller.addEventListener("keydown", key);
  scroller.addEventListener("pointerdown", pointer);
  scroller.addEventListener("scrollend", end);
  scroller.addEventListener("scroll", scroll, { passive: true });
  return {
    // Opening or closing Find changes only the height. Keep the existing
    // scroll offsets instead of centering the previous midpoint 20px away.
    reframe() {
      if (anchor && scroller) anchor = measure(scroller, pages, zoom) ?? anchor;
    },
    scale,
    save,
    report,
    requestPage(page?: number) {
      requested = page;
      reported = page ?? anchor?.page;
      if (page !== undefined && anchor?.page !== page) anchor = undefined;
      restore();
    },
    dispose() {
      disposed = true;
      resize.disconnect();
      scroller.removeEventListener("wheel", wheel);
      scroller.removeEventListener("keydown", key);
      scroller.removeEventListener("pointerdown", pointer);
      scroller.removeEventListener("scrollend", end);
      scroller.removeEventListener("scroll", scroll);
      cancelAnimationFrame(pending);
    },
  };
}
