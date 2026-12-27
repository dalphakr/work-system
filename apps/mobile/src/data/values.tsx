import type {
  OriginalRowsPage,
  OriginalTableDescription,
} from "@work-system/protocol/rdb-structure";

type Column = OriginalTableDescription["columns"][number];
export function numeric(type: string) {
  return /^(?:smallint|integer|bigint|int[248]?|smallserial|serial|bigserial|real|double precision|float[48]?|numeric|decimal)(?:\s*\([\d, ]+\))?$/i.test(
    type,
  );
}

// Preserve decimal scale and arbitrary precision. Identifiers always stay literal.
export function groupDigits(value: string) {
  const number = /^(-?)(\d+)(\.\d+)?$/.exec(value);
  if (!number) return value;
  const [, sign, whole, decimal = ""] = number;
  if (!whole || whole.length < 4) return value;
  const start = whole.length % 3 || 3;
  return (
    sign +
    whole.slice(0, start) +
    whole.slice(start).replace(/\d{3}/g, ",$&") +
    decimal
  );
}
export function fitColumns(
  columns: Column[],
  measured: number[],
  width: number,
  gutter: number,
) {
  if (columns.length === 1) return [width];
  const last = columns.length - 1;
  const sizes = columns.map((_, i) =>
    Math.max(
      56,
      Math.min(
        Math.ceil(measured[i] ?? 0) +
          24 +
          (i === 0 || i === last ? gutter - 12 : 0),
        i === 0 ? Math.round(width * 0.45) : 220,
      ),
    ),
  );
  const flexible = (i: number) =>
    i > 0 && !columns[i]?.primary_key && !numeric(columns[i]?.type ?? "");
  const spare = width - sizes.reduce((a, b) => a + b, 0);
  if (spare <= 0) {
    // Keep a glimpse of the next column without widening short columns
    // or taking space away from a key or numeric value.
    let visible = width;
    for (const [i, size] of sizes.entries()) {
      if (visible < size) {
        const previous = sizes[i - 1] ?? 0;
        if (visible < 48 && previous > 96 && flexible(i - 1)) {
          sizes[i - 1] = Math.max(96, previous - (48 - visible));
        } else if (visible >= 144 && flexible(i) && i !== last) {
          sizes[i] = visible - 48;
        }
        break;
      }
      visible -= size;
    }
    return sizes;
  }
  const flex = sizes.map((w, i) => (flexible(i) ? w : 0));
  const total = flex.reduce((a, b) => a + b, 0);
  return sizes.map((w, i) =>
    total
      ? w + Math.floor((spare * (flex[i] ?? 0)) / total)
      : i === last
        ? w + spare
        : w,
  );
}

// The first column stays pinned. Offsets are relative to its trailing edge.
export function sortOffset(
  widths: number[],
  index: number,
  left: number,
  viewport: number,
) {
  const key = widths[0],
    size = widths[index];
  if (!key || !size || index <= 0) return left;
  const end = widths.slice(0, index + 1).reduce((a, b) => a + b, 0);
  if (end - size >= left + key && end <= left + viewport) return left;
  let offset = 0;
  for (let i = 1; i < index && end - offset > viewport - 48; i++) {
    offset += widths[i] ?? 0;
  }
  const extent = widths.reduce((a, b) => a + b, 0) - viewport;
  return Math.min(offset, Math.max(0, extent));
}

export function edgeFade(widths: number[], edge: number) {
  for (const width of widths) {
    if (edge <= 0) return 0;
    if (edge < width) return Math.min(32, edge);
    edge -= width;
  }
  return 0;
}

// Measure natural chip widths once, then budget for compact controls without
// forcing another browser layout for each possible combination.
export function chipLayout(
  room: number,
  widths: { filter: number; sort: number; columns: number; reset: number },
  active: { filter: boolean; sort: boolean; columns: boolean },
) {
  const { filter, sort, columns, reset } = widths;
  const icon = 32;
  const available = room - (reset ? 28 : 16); // 8 between chips, 12 before Reset
  if (filter + sort + columns + reset <= available) return "full";
  const f = active.filter ? filter : icon;
  const s = active.sort ? sort : icon;
  const c = active.columns ? columns : icon;
  if (f + s + c + reset <= available) return "active";
  if (f + s + c + icon <= available) return "short";
  // Trim trailing controls first. Keep the filter's original words intact.
  if (
    active.sort &&
    f + (s - 52) + (active.columns ? c - 6 : c) + icon <= available
  )
    return "tight";
  const direction = active.sort ? 48 : icon;
  if (f + direction + c + icon <= available) return "direction";
  if (f + direction + icon + icon <= available) return "summary";
  return "counted";
}

export const periods = ["All time", "Last 12 months", "Last 30 days"] as const;
export type Period = (typeof periods)[number];

export function periodBounds(period: Period, today: Date) {
  if (period === "All time") return undefined;
  // The server's upper bound is exclusive. Advance calendar days, not hours,
  // so crossing a daylight-saving transition keeps the same day count.
  const end = new Date(
    Date.UTC(today.getFullYear(), today.getMonth(), today.getDate() + 1),
  );
  const start = new Date(end);
  if (period === "Last 30 days") start.setUTCDate(start.getUTCDate() - 30);
  else {
    const month = start.getUTCMonth();
    start.setUTCFullYear(start.getUTCFullYear() - 1);
    if (start.getUTCMonth() !== month) start.setUTCDate(0);
  }
  return {
    from: start.toISOString().slice(0, 10),
    to: end.toISOString().slice(0, 10),
  };
}

type Snapshot = Pick<OriginalRowsPage["rows"][number], "values" | "references">;

// Query structural sharing retains cell values and references separately.
// A change to discussion counts alone does not invalidate the open record.
export function includesRecord(rows: Snapshot[], record: Snapshot) {
  return rows.some(
    (row) =>
      row.values === record.values && row.references === record.references,
  );
}

// Stage ordinary data edits until refresh. Never retain a previous set of
// cells across a relation change, failed read or reference redaction.
export function holdRows(
  previous: OriginalRowsPage[] | undefined,
  incoming: OriginalRowsPage[] | undefined,
) {
  if (
    !previous?.length ||
    !incoming?.length ||
    previous === incoming ||
    previous.length !== incoming.length
  )
    return false;
  let edited = false;
  for (const [i, page] of incoming.entries()) {
    const before = previous[i];
    if (!before || before.relationOid !== page.relationOid) return false;
    if (page === before) continue;
    if (
      page.rows.some(
        (row) => row.references && Object.keys(row.references).length,
      ) ||
      before.rows.some(
        (row) => row.references && Object.keys(row.references).length,
      )
    )
      return false;
    if (
      page.row_count !== before.row_count ||
      page.rows.length !== before.rows.length ||
      page.rows.some((row, n) => row.values !== before.rows[n]?.values)
    )
      edited = true;
  }
  return edited;
}
