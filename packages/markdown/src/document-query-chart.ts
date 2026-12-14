import { valueText } from "@work-system/ui/patterns/structured-data/data-grid";
import type { EvidenceChartProps } from "@work-system/ui/patterns/structured-data/evidence-components";
import type { QueryBlockResult } from "@work-system/ui/patterns/structured-data/query-block";
import type { DataValue } from "@work-system/ui/patterns/structured-data/structured-data-types";

type ChartResult = Pick<EvidenceChartProps, "data" | "status" | "x" | "series">;

/** Project the visible query result onto the chart axes without executing SQL. */
export function buildDocumentQueryChart(
  result: Extract<QueryBlockResult, { state: "ready" }> | undefined,
  { x, y }: { x: string; y: string },
): ChartResult {
  const data: { category: string; value: number }[] = [];
  const chart = { data, x: "category", series: [{ key: "value", label: y }] };
  if (!result) return { ...chart, status: { state: "loading" } };

  const sum = /^sum\(\s*([A-Za-z_]\w*)\s*\)$/iu.exec(y);
  const column = sum?.[1] ?? y;
  for (const name of [x, column]) {
    if (!result.columns.some((item) => item.name === name)) {
      return {
        ...chart,
        status: { state: "error", title: `Column not found: ${name}` },
      };
    }
  }

  const invalidNumber: ChartResult = {
    ...chart,
    data: [],
    status: {
      state: "error",
      title: `Chart values must be numeric: ${column}`,
    },
  };
  const totals = new Map<DataValue, number>();
  for (const row of result.rows) {
    const category = row.values[x] ?? null;
    const cell = row.values[column];
    if (cell == null) continue;
    const value =
      typeof cell === "string" &&
      /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:e[+-]?[0-9]+)?$/iu.test(
        cell.trim(),
      )
        ? Number(cell)
        : cell;
    if (typeof value !== "number" || !Number.isFinite(value))
      return invalidNumber;
    if (sum) {
      const total = (totals.get(category) ?? 0) + value;
      if (!Number.isFinite(total)) return invalidNumber;
      totals.set(category, total);
    } else {
      data.push({ category: valueText(category), value });
    }
  }
  for (const [category, value] of totals)
    data.push({ category: valueText(category), value });

  return {
    ...chart,
    status: data.length
      ? { state: "ready", rerunning: result.rerunning }
      : { state: "empty" },
  };
}
