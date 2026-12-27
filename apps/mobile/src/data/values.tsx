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
  large = false,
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
        i === 0 ? Math.round(width * (large ? 0.55 : 0.45)) : 220,
      ),
    ),
  );
  const flexible = (i: number) =>
    i > 0 && !columns[i]?.primary_key && !numeric(columns[i]?.type ?? "");
  const spare = width - sizes.reduce((a, b) => a + b, 0);
  if (spare <= 0) {
    const room = width - (sizes[0] ?? 0);
    // A wide name can occupy the whole pane at large text. Keep the
    // next column reachable at its own snap rather than clipping both.
    if (large && flexible(1) && room >= 96)
      sizes[1] = Math.min(room, sizes[1] ?? room);
    // At rest and one snap over, never preview just the leading digits of
    // an amount. Extend the preceding text cell, not the number or the key.
    for (const start of [1, 2]) {
      let visible = room;
      for (let i = start; i <= last && visible > 0; i++) {
        const size = sizes[i] ?? 0;
        if (visible >= size) {
          visible -= size;
          continue;
        }
        const previous = sizes[i - 1] ?? 0;
        if (numeric(columns[i]?.type ?? "")) {
          if (i > start && flexible(i - 1) && previous + visible <= 220)
            sizes[i - 1] = previous + visible;
        } else if (
          start === 1 &&
          large &&
          i === 2 &&
          visible < 48 &&
          flexible(1) &&
          room <= 220
        ) {
          sizes[1] = room;
        } else if (start === 1 && !large) {
          if (visible < 48 && previous > 96 && flexible(i - 1)) {
            sizes[i - 1] = Math.max(96, previous - (48 - visible));
          } else if (
            visible >= 144 &&
            flexible(i) &&
            i !== last &&
            !numeric(columns[i + 1]?.type ?? "")
          ) {
            sizes[i] = visible - 48;
          }
        }
        break;
      }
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

// Split only the display of a long key. Selection and navigation always
// use the original value, including punctuation and leading zeroes.
export function keyLines(
  text: string,
  room: number,
  measure: (value: string) => number,
  measurePrefix = measure,
) {
  const last = text.lastIndexOf("-");
  const split = text.lastIndexOf("-", last - 1);
  if (split < 1 || last <= split + 1 || last === text.length - 1) return;
  const suffix = text.slice(split + 1);
  if (measure(suffix) > room || measure(text) <= room) return;
  const prefix = text.slice(0, split + 1);
  if (measurePrefix(prefix) <= room) return { prefix, suffix };
  let start = split;
  while (start > 0) {
    const next = prefix.lastIndexOf("-", start - 1);
    if (next < 0 || measurePrefix(`…${prefix.slice(next + 1)}`) > room) break;
    start = next;
  }
  return { prefix: `…${prefix.slice(start + 1)}`, suffix };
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

// The three actions always use the same presentation. Reset keeps its label.
export function chipLayout(width: number, scale: number, reset: boolean) {
  const effective = width / scale;
  if (effective >= (reset ? 388 : 314)) return "full";
  return effective >= (reset ? 280 : 220) ? "labels" : "icons";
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
