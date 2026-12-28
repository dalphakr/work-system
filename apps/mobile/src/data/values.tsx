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
  pairedKey?: number,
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
  if (pairedKey !== undefined && flexible(1)) {
    const pin = Math.min(pairedKey, Math.round(width * (large ? 0.55 : 0.45)));
    const lane = width - pin;
    sizes[0] = pin;
    sizes[1] = lane;
    // A short sliver beyond the next snap cannot identify the following field.
    const next = sizes[2];
    if (
      next &&
      flexible(2) &&
      (lane - next < 48 || last === 2 || numeric(columns[3]?.type ?? ""))
    )
      sizes[2] = lane;
    return sizes;
  }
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

// The end of a native scroll range is also a resting position. Align it
// with a real header so a numeric suffix cannot appear beside the pinned key.
export function alignColumnStops(
  columns: Column[],
  sizes: number[],
  viewport: number,
) {
  const lane = viewport - (sizes[0] ?? 0);
  if (
    sizes.length < 2 ||
    lane <= 0 ||
    sizes.reduce((sum, w) => sum + w, 0) <= viewport
  )
    return sizes;

  const widths = sizes.map((size, i) => (i ? Math.min(size, lane) : size));
  let first = widths.length;
  let free = lane;
  let text: number | undefined;
  while (first > 1) {
    const size = widths[first - 1] ?? 0;
    if (size > free) break;
    first--;
    free -= size;
    const column = columns[first];
    if (column && !column.primary_key && !numeric(column.type)) text ??= first;
  }
  // Prefer showing more text. Otherwise the right-aligned last number gets
  // extra space on its leading side.
  const fill = text ?? widths.length - 1;
  widths[fill] = (widths[fill] ?? 0) + free;

  // Work backwards so extending a column never disturbs a later stop.
  for (let start = first - 1; start > 0; start--) {
    let space = lane;
    for (let i = start; i < widths.length && space > 0; i++) {
      const size = widths[i] ?? 0;
      if (size > space) {
        if (numeric(columns[i]?.type ?? ""))
          widths[start] = (widths[start] ?? 0) + space;
        break;
      }
      space -= size;
    }
  }
  return widths;
}

// Display splits never change the strings used for sorting, navigation or copy.
export function keyParts(text: string) {
  const last = text.lastIndexOf("-");
  const split = text.lastIndexOf("-", last - 1);
  if (split < 1 || last <= split + 1 || last === text.length - 1) return;
  return { prefix: text.slice(0, split + 1), suffix: text.slice(split + 1) };
}

export function nameParts(text: string) {
  const separator = " · ";
  const at = text.indexOf(separator);
  if (at < 1 || at + separator.length === text.length) return;
  return {
    qualifier: text.slice(0, at),
    name: text.slice(at + separator.length),
  };
}

function textColumn(column: Column) {
  return /^(?:text|citext|varchar|character varying|character|char)(?:\(\d+\))?$/i.test(
    column.type,
  );
}

export function textLabel(column: Column) {
  return (
    !column.primary_key && !/(^|_)id$/i.test(column.name) && textColumn(column)
  );
}

// Only a textual identifier beside a plain display name uses the paired
// layout. References have their own labels, icons and redaction rules.
export function labelFit(
  columns: Column[],
  rows: OriginalRowsPage["rows"],
  viewport: number,
  gutter: number,
  large: boolean,
  measureKey: (value: string) => number,
  measureCaption: (value: string) => number,
) {
  const [key, label] = columns;
  if (
    !key ||
    !label ||
    !textLabel(label) ||
    !(key.primary_key || /(^|_)id$/i.test(key.name)) ||
    !textColumn(key) ||
    !(
      key.name.toLowerCase() === `${label.name.toLowerCase()}_id` ||
      /(^|_)(name|label|title)$/i.test(label.name)
    )
  )
    return;
  const limit = Math.round(viewport * (large ? 0.55 : 0.45));
  const padding = gutter + 12;
  let pin = Math.ceil(measureCaption(key.name)) + padding;
  let qualifier = 0;
  let paired = false;
  for (const row of rows) {
    if (row.references?.[key.name] || row.references?.[label.name]) continue;
    const id = row.values[key.name];
    if (!id) continue;
    const parts = keyParts(id);
    if (!parts || measureKey(id) <= limit - padding) continue;
    paired = true;
    // At narrow widths let the prefix wrap at its own hyphens. Keep the
    // distinguishing pair together whenever it fits under the pin cap.
    const prefix = Math.ceil(measureCaption(parts.prefix)) + padding;
    pin = Math.max(
      pin,
      Math.ceil(measureKey(parts.suffix)) + padding,
      prefix <= limit ? prefix : 0,
    );
    const name = nameParts(row.values[label.name] ?? "");
    if (name) qualifier = Math.max(qualifier, measureCaption(name.qualifier));
  }
  if (!paired) return;
  const width = large ? Math.min(limit, pin) : limit;
  const room = viewport - width - gutter;
  return { width, compact: qualifier > room - 12 && qualifier <= room - 8 };
}

// All three measurements start at the same top inset. A taller name
// qualifier shifts the key down before its last line anchors the next field.
export function baselineOffsets(key: number, name?: number, next?: number) {
  const suffix = Math.max(key, name ?? key);
  return {
    key: suffix - key,
    name: suffix - (name ?? suffix),
    next: suffix - (next ?? suffix),
  };
}

export function keyLines(
  text: string,
  room: number,
  measure: (value: string) => number,
  measurePrefix = measure,
) {
  const parts = keyParts(text);
  if (!parts || measure(parts.suffix) > room || measure(text) <= room) return;
  const { prefix, suffix } = parts;
  const split = prefix.length - 1;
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
