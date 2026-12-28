import type { pageLayout } from "./pdf-layout";

type Layout = ReturnType<typeof pageLayout>;
export type PdfView = {
  layout: Layout;
  page: number;
  zoom: number;
  top: number;
  left: number;
  inset: number;
};

// The opening cue scrolls with the first sheet. On the last sheet its
// leading 8px scroll away, leaving the full 12px inter-page gap below it.
export function pageStart(layout: Layout, page: number, inset: number) {
  if (page === 1) return 0;
  const pinned = inset > 0 && layout.top(page + 1) > layout.end;
  const clearance = pinned ? inset - 8 + 12 : 8;
  return inset + layout.top(page) - clearance;
}

export function reflowTop(old: PdfView, layout: Layout, inset: number) {
  const { page, top } = old;
  const start = pageStart(old.layout, page, old.inset);
  // Keep an aligned jump aligned when the real dimensions arrive.
  if (Math.abs(top - start) < 1) return pageStart(layout, page, inset);
  const y = top - old.inset + 8;
  const n = old.layout.at(y);
  const offset = y - old.layout.top(n);
  if (n === 1 && offset < 0) return Math.max(0, inset + offset);
  return (
    layout.top(n) +
    (offset / old.layout.height(n)) * layout.height(n) +
    inset -
    8
  );
}

export type PaperTap = {
  timeStamp: number;
  clientX: number;
  clientY: number;
};

export function isDoubleTap(first: PaperTap | undefined, second: PaperTap) {
  return (
    !!first &&
    second.timeStamp - first.timeStamp < 350 &&
    Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY) <
      24
  );
}
