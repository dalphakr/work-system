export type Size = { width: number; height: number };
export type View = "continuous" | "single" | "two";
export type Zoom = "auto" | "fit-width" | "fit-page" | number;
export type Settings = {
  view: View;
  zoom: Zoom;
  rotation: number;
  thumbnails?: boolean;
};
export type Sheet = Size & { page: number; left: number };
export type Row = Size & { top: number; scale: number; sheets: Sheet[] };
export type Layout = Size & { rows: Row[] };

const margin = 24;
const gap = 16;
const steps = [
  25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400,
];

export function stepZoom(percent: number, direction: number) {
  return (
    (direction > 0
      ? (steps.find((v) => v > percent) ?? 400)
      : (steps.findLast((v) => v < percent) ?? 25)) / 100
  );
}

export function firstPage(page: number, view: View) {
  return view === "two" && page % 2 === 0 ? page - 1 : page;
}

// PDF units at 72 dpi become CSS pixels at 96 dpi. The page's intrinsic
// rotation and user unit are already included by PDF.js.
export function paper(size: Size, rotation: number) {
  const width = Math.max(1, Math.round((size.width * 4) / 3));
  const height = Math.max(1, Math.round((size.height * 4) / 3));
  return rotation % 180 ? { width: height, height: width } : { width, height };
}

// Known sheets always use their own dimensions. Unknown sheets borrow the
// first sheet until they approach either viewport. A pair shares one scale.
export function layoutPages(
  total: number,
  sizeOf: (page: number) => Size,
  viewport: Size,
  { view, zoom, rotation }: Settings,
  single: number,
  thumbnails = false,
): Layout {
  const rows: Row[] = [];
  const pair = !thumbnails && view === "two";
  const only = !thumbnails && view === "single";
  const padding = thumbnails ? 0 : margin;
  const available = Math.max(1, viewport.width - padding * 2);
  let width = available;
  let top = thumbnails ? 12 : padding;
  for (
    let page = only ? single : 1;
    page <= (only ? single : total);
    page += pair ? 2 : 1
  ) {
    const a = paper(sizeOf(page), rotation);
    const b =
      pair && page < total ? paper(sizeOf(page + 1), rotation) : undefined;
    // Keep a final unpaired sheet at half width in automatic/fit modes.
    const fit =
      Math.max(1, available - (pair ? gap : 0)) /
      (a.width + (pair ? (b ?? a).width : 0));
    const heightFit =
      Math.max(1, viewport.height - 2 * padding) /
      Math.max(a.height, b?.height ?? 0);
    const scale = thumbnails
      ? Math.min((a.width > a.height ? 112 : 96) / a.width, 160 / a.height)
      : zoom === "auto"
        ? Math.min(1, fit)
        : zoom === "fit-page"
          ? Math.min(fit, heightFit)
          : zoom === "fit-width"
            ? fit
            : zoom;
    const sheet = (size: Size, page: number, left: number): Sheet => ({
      page,
      left,
      width: Math.max(1, Math.round(size.width * scale)),
      height: Math.max(1, Math.round(size.height * scale)),
    });
    const first = sheet(a, page, 0);
    const sheets = [first];
    if (b) {
      const second = sheet(b, page + 1, first.width + gap);
      if (typeof zoom !== "number" && second.left + second.width > available)
        second.width = Math.max(1, available - second.left);
      sheets.push(second);
    }
    const last = sheets.at(-1) ?? first;
    const rowWidth = last.left + last.width;
    const height = Math.max(first.height, last.height) + (thumbnails ? 36 : 0);
    if (only)
      top = Math.max(padding, Math.floor((viewport.height - height) / 2));
    rows.push({ top, width: rowWidth, height, sheets, scale });
    top += height + (thumbnails ? 4 : gap);
    width = Math.max(width, rowWidth);
  }
  return {
    rows,
    width: width + padding * 2,
    height: Math.max(
      viewport.height,
      top - (thumbnails ? 4 : gap) + (thumbnails ? 16 : padding),
    ),
  };
}

export function rowIndex(rows: Row[], y: number) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((rows[mid]?.top ?? Infinity) <= y) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

export function visibleRows(layout: Layout, offset: number, height: number) {
  const { rows } = layout;
  return rows.slice(
    rowIndex(rows, offset - height / 2),
    rowIndex(rows, offset + height * 1.5) + 1,
  );
}

export function rowFor(layout: Layout, page: number, view: View) {
  return layout.rows[
    view === "single"
      ? 0
      : view === "two"
        ? Math.floor((page - 1) / 2)
        : page - 1
  ];
}

export function wheelTurn(top: number, bottom: number, delta: number) {
  if (delta > 0 && top >= bottom - 1) return 1;
  if (delta < 0 && top <= 0) return -1;
  return 0;
}
