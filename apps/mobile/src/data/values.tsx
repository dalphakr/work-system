import type { OriginalTableDescription } from "@work-system/protocol/rdb-structure";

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
  const spare = width - sizes.reduce((a, b) => a + b, 0);
  if (spare <= 0) return sizes;
  const flex = sizes.map((w, i) =>
    i && !columns[i]?.primary_key && !numeric(columns[i]?.type ?? "") ? w : 0,
  );
  const total = flex.reduce((a, b) => a + b, 0);
  return sizes.map((w, i) =>
    total
      ? w + Math.floor((spare * (flex[i] ?? 0)) / total)
      : i === last
        ? w + spare
        : w,
  );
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
