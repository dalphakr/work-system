import type { buildDocumentQueryChart } from "@work-system/markdown";
import { EvidenceChartPlot } from "@work-system/ui/patterns/structured-data/evidence-components";
import type { QueryBlockResult } from "@work-system/ui/patterns/structured-data/query-block";
import { useMemo, useState } from "react";
import { groupDigits } from "../data/values";
import { barTicks, valueTicks } from "./report-layout";
import { reportMeasure, useReportMeasure } from "./report-measure";

type Plot = ReturnType<typeof buildDocumentQueryChart>;
type Ready = Extract<QueryBlockResult, { state: "ready" }>;

export function reportPoints(chart: Plot, result: Ready, title?: string) {
  const metric = chart.series[0]?.label ?? "";
  // The shared plot projects to numbers. Retain the corresponding original
  // decimal text for direct columns, skipping the same nulls as the plot.
  const direct =
    !/^sum\(/i.test(metric) &&
    result.columns.some((column) => column.name === metric);
  const raw: string[] = [];
  if (direct) {
    for (const row of result.rows) {
      const cell = row.values[metric];
      if (cell != null) raw.push(String(cell));
    }
  }
  return chart.data.map((row, i) => {
    const category = String(row[chart.x]);
    const amount = Number(row.value);
    const label = title ? category : `${category} ${metric}`;
    return {
      category,
      label,
      amount,
      value: groupDigits(raw[i] ?? String(amount)),
    };
  });
}

export function ReportBars({
  chart,
  result,
  title,
}: {
  chart: Plot;
  result: Ready;
  title?: string;
}) {
  const { size, probe } = useReportMeasure();
  const width = Math.max(0, size.width - 40);
  const [selection, select] = useState<{
    rows: Ready["rows"];
    index: number;
  }>();
  const active = selection?.rows === result.rows ? selection.index : undefined;
  const points = useMemo(
    () => reportPoints(chart, result, title),
    [chart, result, title],
  );
  const { centers, interval } = useMemo(() => {
    const measure = reportMeasure(size, 600, 12);
    return barTicks(
      width,
      points.map(({ category }) => measure(category)),
    );
  }, [width, size, points]);
  const ticks = useMemo(
    () => valueTicks(points.map((p) => p.amount)),
    [points],
  );
  const current = active === undefined ? undefined : points[active];
  const band = width / points.length;
  const center = ((active ?? 0) + 0.5) * band;
  const toggle = (index: number) =>
    select(active === index ? undefined : { rows: result.rows, index });
  return (
    <div className="fr-bars" data-selected={current ? active : undefined}>
      <span aria-hidden className="fr-measure" ref={probe} />
      <EvidenceChartPlot
        {...chart}
        type="bar"
        barLayout={{
          barCategoryGap: "21%",
          maxBarSize: 40,
          margin: { left: 0, right: 0, top: 40, bottom: 0 },
        }}
        barPresentation={{
          xAxis: {
            height: 28,
            tickSize: 0,
            interval,
            tick: ({ index, y }) => {
              const i = index * (interval + 1);
              return (
                <text
                  x={40 + (centers[i] ?? 0)}
                  y={Number(y) + 8}
                  textAnchor="middle"
                  dominantBaseline="central"
                  className="fr-bar-tick"
                  data-selected={active === i || undefined}
                >
                  {points[i]?.category}
                </text>
              );
            },
          },
          yAxis: {
            tickMargin: 8,
            tickSize: 0,
            ...(ticks && {
              ticks,
              domain: [ticks[0] ?? 0, ticks.at(-1) ?? 0],
              interval: 0,
            }),
          },
          renderBar: (index, mark) => {
            const point = points[index];
            if (!point) return mark;
            return (
              /* biome-ignore lint/a11y/useSemanticElements: SVG groups need an explicit button role for each selectable band. */
              <g
                className="fr-bar"
                data-mark={index}
                role="button"
                tabIndex={(active ?? 0) === index ? 0 : -1}
                aria-label={`${point.label} ${point.value}`}
                aria-pressed={active === index}
                onClick={() => toggle(index)}
                onKeyDown={(event) => {
                  const { key, currentTarget } = event;
                  if (key === "Enter" || key === " ") toggle(index);
                  else if (key === "Escape") select(undefined);
                  else {
                    const next =
                      key === "Home"
                        ? 0
                        : key === "End"
                          ? points.length - 1
                          : key === "ArrowLeft"
                            ? index - 1
                            : key === "ArrowRight"
                              ? index + 1
                              : undefined;
                    if (next === undefined) return;
                    if (points[next]) {
                      select({ rows: result.rows, index: next });
                      currentTarget.ownerSVGElement
                        ?.querySelector<SVGGElement>(`[data-mark="${next}"]`)
                        ?.focus({ preventScroll: true });
                    }
                  }
                  event.preventDefault();
                  event.stopPropagation();
                }}
              >
                <rect
                  x={40 + index * band}
                  width={band}
                  y={40}
                  height={132}
                  fill="transparent"
                />
                {mark}
              </g>
            );
          },
        }}
      />
      <div className="fr-bar-readout" aria-live="polite" aria-atomic="true">
        {current && (
          <div
            key={active}
            style={{
              left: center,
              transform: `translateX(clamp(${-center}px, -50%, calc(${width - center}px - 100%)))`,
            }}
          >
            <span>{current.label}</span> <strong>{current.value}</strong>
          </div>
        )}
      </div>
    </div>
  );
}
